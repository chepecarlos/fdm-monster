import { Repository, Not, IsNull } from "typeorm";
import { PrintJob } from "@/entities/print-job.entity";
import { Printer } from "@/entities/printer.entity";
import EventEmitter2 from "eventemitter2";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { TypeormService } from "@/services/typeorm/typeorm.service";
import { LoggerService } from "@/handlers/logger";
import { PrinterApiFactory } from "@/services/printer-api.factory";
import { FileStorageService } from "@/services/file-storage.service";
import { PrinterSocketStore } from "@/state/printer-socket.store";
import { SOCKET_STATE } from "@/shared/dtos/socket-state.type";
import { API_STATE } from "@/shared/dtos/api-state.type";
import { captureException } from "@sentry/node";
import AdmZip from "adm-zip";
import { threeMfHasGcode } from "@/utils/parsers/3mf.parser";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PrinterNotReadyException,
} from "@/exceptions/runtime.exceptions";
import { NotificationService } from "@/services/orm/notification.service";
import { PrinterEventsCache } from "@/state/printer-events.cache";
import { FileUploadTrackerCache } from "@/state/file-upload-tracker.cache";
import { MoonrakerType, OctoprintType } from "@/services/printer-api.interface";
import type { OctoprintApi } from "@/services/octoprint.api";
import { getSpoolmanToolFilaments } from "@/services/octoprint/spoolman-tools.util";
import type { MoonrakerApi } from "@/services/moonraker.api";
import { GCodeParser } from "@/utils/parsers/gcode.parser";
import { extractFilamentSlots, type FilamentSlot } from "@/utils/parsers/filament-slots.util";
import {
  suggestFilamentMap,
  type FilamentMapEntry,
  type FilamentMapStartOptions,
  type AutoReplenishSettings,
  type LoadedFilament,
} from "@/services/moonraker/snapmaker-u1.util";

export type FilamentMappingDto =
  | { supported: false }
  | {
      supported: true;
      /** "remap": the tool head of every filament can be chosen (Snapmaker U1). "check": only shown to compare (OctoPrint + Spoolman) */
      mode: "remap" | "check";
      machineType: string;
      loaded: LoadedFilament[];
      required: FilamentSlot[];
      suggested: FilamentMapEntry[];
      /** U1 firmware runout handling: it may continue with another tool head of the same type */
      autoReplenish?: AutoReplenishSettings | null;
    };

export interface QueuedJob {
  id: number;
  fileName: string;
  queuePosition: number;
  status: string;
  estimatedTimeSeconds?: number;
  filamentGrams?: number;
  createdAt: Date;
}

export interface IPrintQueueService {
  addToQueue(printerId: number, jobId: number, position?: number): Promise<void>;

  addCopiesToQueue(printerId: number, jobId: number, count?: number): Promise<number[]>;

  removeFromQueue(jobId: number): Promise<void>;

  getQueue(printerId: number): Promise<QueuedJob[]>;

  getGlobalQueuePaged(page: number, pageSize: number): Promise<[PrintJob[], number]>;

  getNextInQueue(printerId: number): Promise<PrintJob | null>;

  reorderQueue(printerId: number, jobIds: number[]): Promise<void>;

  clearQueue(printerId: number): Promise<void>;

  processQueue(printerId: number): Promise<PrintJob | null>;
}

/**
 * Simplified service for managing print job queues per printer
 */
export const MAX_QUEUE_COPIES = 50;

export class PrintQueueService implements IPrintQueueService {
  printJobRepository: Repository<PrintJob>;
  printerRepository: Repository<Printer>;
  eventEmitter2: EventEmitter2;
  private readonly logger: LoggerService;

  constructor(
    loggerFactory: ILoggerFactory,
    typeormService: TypeormService,
    eventEmitter2: EventEmitter2,
    private readonly printerApiFactory: PrinterApiFactory,
    private readonly fileStorageService: FileStorageService,
    private readonly printerSocketStore: PrinterSocketStore,
    private readonly printerEventsCache: PrinterEventsCache,
    private readonly notificationService: NotificationService,
    private readonly fileUploadTrackerCache: FileUploadTrackerCache,
  ) {
    this.printJobRepository = typeormService.getDataSource().getRepository(PrintJob);
    this.printerRepository = typeormService.getDataSource().getRepository(Printer);
    this.eventEmitter2 = eventEmitter2;
    this.logger = loggerFactory(PrintQueueService.name);

    this.eventEmitter2.on(
      "printQueue.jobSubmitted",
      (event: {
        printerId: number;
        jobId: number;
        fileName: string;
        fileStorageId?: string;
        queuePosition?: number | null;
        filamentMap?: FilamentMapStartOptions;
      }) => {
        this.handleJobSubmission(
          event.printerId,
          event.jobId,
          event.fileName,
          event.fileStorageId,
          event.queuePosition,
          event.filamentMap,
        ).catch((error) => {
          this.logger.error(`Failed to handle job submission for job ${event.jobId}`, error);
          captureException(error);
        });
      },
    );
  }

  private isPrinterConnected(printerId: number): { connected: boolean; reason?: string } {
    const socket = this.printerSocketStore.getPrinterSocket(printerId);

    if (!socket) {
      return { connected: false, reason: "No socket connection found" };
    }

    const socketState = socket.socketState;
    const apiState = socket.apiState;

    if (socketState !== SOCKET_STATE.opened && socketState !== SOCKET_STATE.authenticated) {
      return { connected: false, reason: `Socket not connected (state: ${socketState})` };
    }

    if (apiState !== API_STATE.responding) {
      return { connected: false, reason: `Printer not responding (API state: ${apiState})` };
    }

    return { connected: true };
  }

  /**
   * True while the printer reports a print in progress (printing, paused, pausing or cancelling). Submitting another
   * job then would upload over the running file or start a second print.
   */
  private async isPrinterBusy(printerId: number): Promise<boolean> {
    const events = await this.printerEventsCache.getPrinterSocketEvents(printerId);
    const flags = events?.current?.payload?.state?.flags;
    return !!(flags?.printing || flags?.paused || flags?.pausing || flags?.cancelling);
  }

  /**
   * Why the printer cannot take a print now, from its last known state: disabled, not answering, or not operational
   * (OctoPrint "Offline after error", Klipper not ready). Null when it looks ready or nothing is known yet.
   */
  async getPrinterNotReadyReason(printerId: number): Promise<string | null> {
    const printer = await this.printerRepository.findOne({ where: { id: printerId } });
    if (printer && !printer.enabled) return "Disabled";

    const apiState = this.printerSocketStore.getPrinterSocket(printerId)?.apiState;
    if (apiState === API_STATE.noResponse) return "Not responding";
    if (apiState === API_STATE.authFail || apiState === API_STATE.globalKey) return "Authentication failed";

    const events = await this.printerEventsCache.getPrinterSocketEvents(printerId);
    const state = events?.current?.payload?.state;
    if (state?.flags && state.flags.operational === false) {
      return state.text || state.error || "Not operational";
    }
    return null;
  }

  private async getPrinterName(printerId: number): Promise<string> {
    const printer = await this.printerRepository.findOne({ where: { id: printerId } });
    return printer?.name ?? `printer ${printerId}`;
  }

  async addToQueue(printerId: number, jobId: number, position?: number): Promise<void> {
    const job = await this.printJobRepository.findOne({ where: { id: jobId } });
    if (!job) {
      throw new Error(`Print job ${jobId} not found`);
    }

    this.ensurePrinterAssignment(job, printerId);

    if (position === undefined || position === null) {
      const maxPosition = await this.getMaxQueuePosition(printerId);
      job.queuePosition = (maxPosition ?? -1) + 1;
    } else {
      await this.shiftQueuePositions(printerId, position);
      job.queuePosition = position;
    }

    job.status = "QUEUED";
    await this.printJobRepository.save(job);

    this.logger.log(`Added job ${jobId} to printer ${printerId} queue at position ${job.queuePosition}`);
    this.eventEmitter2.emit("printQueue.jobAdded", {
      printerId,
      jobId,
      position: job.queuePosition,
    });
  }

  /**
   * Adds `count` copies of a job (same file and metadata) to a printer queue. When the job is queued on that printer
   * the copies go right after it, otherwise at the end. Every copy is its own job, like queueing the file again.
   *
   * @returns the ids of the new jobs
   */
  async addCopiesToQueue(printerId: number, jobId: number, count = 1): Promise<number[]> {
    if (!Number.isInteger(count) || count < 1 || count > MAX_QUEUE_COPIES) {
      throw new BadRequestException(`Copies must be a whole number between 1 and ${MAX_QUEUE_COPIES}`);
    }
    const source = await this.printJobRepository.findOne({ where: { id: jobId } });
    if (!source) {
      throw new NotFoundException(`Print job ${jobId} not found`);
    }
    const printer = await this.printerRepository.findOne({ where: { id: printerId } });
    if (!printer) {
      throw new NotFoundException(`Printer ${printerId} not found`);
    }

    let position =
      source.printerId === printerId && source.queuePosition !== null ? source.queuePosition + 1 : undefined;
    const ids: number[] = [];
    for (let i = 0; i < count; i++) {
      const copy = await this.printJobRepository.save(
        this.printJobRepository.create({
          printerId,
          printerName: printer.name,
          fileName: source.fileName,
          fileFormat: source.fileFormat,
          fileSize: source.fileSize,
          fileHash: source.fileHash,
          fileStorageId: source.fileStorageId,
          metadata: source.metadata,
          analysisState: source.analysisState,
          analyzedAt: source.analyzedAt,
          status: "PENDING",
        }),
      );
      await this.addToQueue(printerId, copy.id, position);
      if (position !== undefined) position++;
      ids.push(copy.id);
    }

    this.logger.log(`Added ${count} copies of job ${jobId} to printer ${printerId} queue`);
    return ids;
  }

  async removeFromQueue(jobId: number): Promise<void> {
    const job = await this.printJobRepository.findOne({ where: { id: jobId } });
    if (!job) {
      throw new Error(`Print job ${jobId} not found`);
    }

    const printerId = job.printerId;
    const oldPosition = job.queuePosition;

    job.queuePosition = null;
    if (job.status === "QUEUED") {
      job.status = "PENDING";
    }
    await this.printJobRepository.save(job);

    if (oldPosition !== null && printerId) {
      await this.compactQueuePositions(printerId, oldPosition);
    }

    this.logger.log(`Removed job ${jobId} from queue`);
    this.eventEmitter2.emit("printQueue.jobRemoved", {
      printerId,
      jobId,
    });
  }

  async getQueue(printerId: number): Promise<QueuedJob[]> {
    const jobs = await this.printJobRepository.find({
      where: {
        printerId,
        status: "QUEUED",
        queuePosition: Not(IsNull()),
      },
      order: { queuePosition: "ASC" },
    });

    return jobs.map((j) => ({
      id: j.id,
      fileName: j.fileName,
      queuePosition: j.queuePosition!,
      status: j.status,
      estimatedTimeSeconds: (j.metadata as any)?.gcodePrintTimeSeconds,
      filamentGrams: (j.metadata as any)?.filamentUsedGrams,
      createdAt: j.createdAt,
    }));
  }

  async getGlobalQueuePaged(page: number, pageSize: number): Promise<[PrintJob[], number]> {
    const skip = (page - 1) * pageSize;

    return await this.printJobRepository.findAndCount({
      where: { status: "QUEUED" },
      order: {
        printerId: "ASC",
        queuePosition: "ASC",
      },
      relations: ["printer"],
      take: pageSize,
      skip: skip,
    });
  }

  async getNextInQueue(printerId: number): Promise<PrintJob | null> {
    return this.printJobRepository.findOne({
      where: {
        printerId,
        status: "QUEUED",
        queuePosition: Not(IsNull()),
      },
      order: { queuePosition: "ASC" },
    });
  }

  async reorderQueue(printerId: number, jobIds: number[]): Promise<void> {
    for (let i = 0; i < jobIds.length; i++) {
      const job = await this.printJobRepository.findOne({ where: { id: jobIds[i] } });
      if (job?.printerId === printerId) {
        job.queuePosition = i;
        await this.printJobRepository.save(job);
      }
    }

    this.logger.log(`Reordered queue for printer ${printerId}`);
    this.eventEmitter2.emit("printQueue.reordered", { printerId });
  }

  async clearQueue(printerId: number): Promise<void> {
    const jobs = await this.printJobRepository.find({
      where: {
        printerId,
        status: "QUEUED",
      },
    });

    for (const job of jobs) {
      job.status = "PENDING";
      job.queuePosition = null;
      await this.printJobRepository.save(job);
    }

    this.logger.log(`Cleared queue for printer ${printerId} (${jobs.length} jobs)`);
    this.eventEmitter2.emit("printQueue.cleared", { printerId });
  }

  async processQueue(printerId: number): Promise<PrintJob | null> {
    const nextJob = await this.getNextInQueue(printerId);

    if (!nextJob) {
      this.logger.log(`No jobs in queue for printer ${printerId}`);
      return null;
    }

    this.logger.log(`Processing queue: next job is ${nextJob.id} (${nextJob.fileName})`);

    this.eventEmitter2.emit("printQueue.processNext", {
      printerId,
      jobId: nextJob.id,
      fileName: nextJob.fileName,
      fileStorageId: nextJob.fileStorageId,
    });

    return nextJob;
  }

  private ensurePrinterAssignment(job: PrintJob, printerId: number): void {
    if (!job.printerId) {
      job.printerId = printerId;
    } else if (job.printerId !== printerId) {
      throw new Error(`Job ${job.id} belongs to printer ${job.printerId}, cannot submit to printer ${printerId}`);
    }
  }

  private async getMaxQueuePosition(printerId: number): Promise<number | null> {
    const result = await this.printJobRepository
      .createQueryBuilder("job")
      .select("MAX(job.queuePosition)", "max")
      .where("job.printerId = :printerId", { printerId })
      .getRawOne();

    return result?.max ?? null;
  }

  private async shiftQueuePositions(printerId: number, fromPosition: number): Promise<void> {
    await this.printJobRepository
      .createQueryBuilder()
      .update(PrintJob)
      .set({ queuePosition: () => "queuePosition + 1" })
      .where("printerId = :printerId", { printerId })
      .andWhere("queuePosition >= :fromPosition", { fromPosition })
      .execute();
  }

  private async compactQueuePositions(printerId: number, removedPosition: number): Promise<void> {
    await this.printJobRepository
      .createQueryBuilder()
      .update(PrintJob)
      .set({ queuePosition: () => "queuePosition - 1" })
      .where("printerId = :printerId", { printerId })
      .andWhere("queuePosition > :removedPosition", { removedPosition })
      .execute();
  }

  /**
   * Tool -> tool head mapping info for printers that support choosing the tool head per filament
   * (Snapmaker U1). `supported` is false for every other printer, which then prints as usual.
   */
  async getFilamentMapping(printerId: number, jobId: number): Promise<FilamentMappingDto> {
    const job = await this.printJobRepository.findOne({ where: { id: jobId } });
    if (!job) {
      throw new NotFoundException(`Print job ${jobId} not found`);
    }
    await this.ensurePrintable(job);

    const printerApi = this.printerApiFactory.getById(printerId);
    if (printerApi.type === OctoprintType) {
      return this.getSpoolmanCheck(printerId, job);
    }
    if (printerApi.type !== MoonrakerType) {
      return { supported: false };
    }

    const u1 = await (printerApi as MoonrakerApi).getSnapmakerU1Filaments();
    if (!u1) {
      return { supported: false };
    }

    const required = await this.readRequiredFilaments(job);

    return {
      supported: true,
      mode: "remap",
      machineType: u1.machineType,
      loaded: u1.loaded,
      required,
      suggested: suggestFilamentMap(required, u1.loaded),
      autoReplenish: u1.autoReplenish ?? null,
    };
  }

  /**
   * A project 3MF without sliced G-code cannot be printed by any printer type,
   * so refuse it before the job is marked as printing.
   */
  private async ensurePrintable(job: PrintJob): Promise<void> {
    if (job.fileFormat !== "3mf" || !job.fileStorageId) {
      return;
    }

    const zip = new AdmZip(await this.fileStorageService.getFile(job.fileStorageId));
    if (!threeMfHasGcode(zip)) {
      throw new BadRequestException(
        `${job.fileName} is a 3MF project without sliced G-code. Slice it and export the plate G-code (.gcode or .gcode.3mf) before printing`,
      );
    }
  }

  private async readRequiredFilaments(job: PrintJob): Promise<FilamentSlot[]> {
    if (!job.fileStorageId || (job.fileFormat ?? "gcode") !== "gcode") {
      return [];
    }
    const filePath = this.fileStorageService.getFilePath(job.fileStorageId);
    const parsed = await new GCodeParser().parse(filePath);
    return extractFilamentSlots(parsed.raw.metadata, parsed.raw.metadata.generated_by);
  }

  /**
   * OctoPrint with the Spoolman plugin: compare the filaments of the file with the spool selected for every
   * tool. The tools cannot be remapped, so this never blocks a print: anything that fails just means
   * "not supported" and the job is sent as usual.
   */
  private async getSpoolmanCheck(printerId: number, job: PrintJob): Promise<FilamentMappingDto> {
    try {
      const printerApi = this.printerApiFactory.getById(printerId) as OctoprintApi;
      const loaded = await getSpoolmanToolFilaments(await printerApi.getSettings());
      if (!loaded) {
        return { supported: false };
      }

      const required = await this.readRequiredFilaments(job);
      return {
        supported: true,
        mode: "check",
        machineType: "OctoPrint + Spoolman",
        loaded,
        required,
        suggested: required.map((slot) => ({
          tool: slot.tool,
          head: loaded.some((tool) => tool.head === slot.tool) ? slot.tool : null,
        })),
      };
    } catch (error) {
      this.logger.warn(`Could not read the Spoolman spools of printer ${printerId}: ${error}`);
      return { supported: false };
    }
  }

  async submitToPrinter(printerId: number, jobId: number, filamentMap?: FilamentMapStartOptions): Promise<void> {
    const job = await this.printJobRepository.findOne({ where: { id: jobId } });

    if (!job) {
      throw new Error(`Print job ${jobId} not found`);
    }

    this.ensurePrinterAssignment(job, printerId);
    await this.ensurePrintable(job);

    if (await this.isPrinterBusy(printerId)) {
      throw new ConflictException(`Printer ${printerId} is already printing, wait until it finishes`);
    }

    const notReady = await this.getPrinterNotReadyReason(printerId);
    if (notReady) {
      const printerName = await this.getPrinterName(printerId);
      this.logger.warn(
        `Not submitting job ${jobId} (${job.fileName}) to ${printerName}: printer not ready (${notReady})`,
      );
      await this.notificationService.create({
        level: "warning",
        code: "submitRefused",
        message: `${job.fileName} was not sent to ${printerName}: the printer is not ready (${notReady}). It stays in the queue.`,
        params: { fileName: job.fileName, printerName, state: notReady },
        printerId,
        jobId,
      });
      throw new PrinterNotReadyException(`${printerName} is not ready: ${notReady}`, notReady);
    }

    const queuePosition = job.queuePosition;
    if (job.queuePosition !== null) {
      const oldPosition = job.queuePosition;
      job.queuePosition = null;
      await this.compactQueuePositions(printerId, oldPosition);
    }

    job.status = "PRINTING";
    job.startedAt = new Date();
    await this.printJobRepository.save(job);

    this.logger.log(`Submitting job ${jobId} (${job.fileName}) to printer ${printerId}`);
    this.eventEmitter2.emit("printQueue.jobSubmitted", {
      printerId,
      jobId: job.id,
      fileName: job.fileName,
      fileStorageId: job.fileStorageId,
      queuePosition,
      filamentMap,
    });
  }

  private async handleJobSubmission(
    printerId: number,
    jobId: number,
    fileName: string,
    fileStorageId?: string,
    queuePosition?: number | null,
    filamentMap?: FilamentMapStartOptions,
  ): Promise<void> {
    this.logger.log(`Handling job submission for job ${jobId} on printer ${printerId}`);

    try {
      if (!fileStorageId) {
        throw new Error(`Job ${jobId} has no fileStorageId - cannot submit to printer`);
      }
      const printerApi = this.printerApiFactory.getById(printerId);

      const fileSize = this.fileStorageService.getFileSize(fileStorageId);
      const fileStream = this.fileStorageService.readFileStream(fileStorageId);

      this.logger.log(`Uploading file ${fileName} to printer ${printerId} and starting print`);
      const withFilamentMap = !!filamentMap && printerApi.type === MoonrakerType;
      // Tracked like an upload from the files page, so the progress shows on the printer tile
      const uploadToken = this.fileUploadTrackerCache.addNamedUploadTracker(fileName, printerId);
      await printerApi.uploadFile({
        stream: fileStream,
        fileName,
        contentLength: fileSize,
        startPrint: !withFilamentMap,
        uploadToken,
      });
      if (withFilamentMap) {
        this.logger.log(
          `Starting ${fileName} on printer ${printerId} with tool map ${JSON.stringify(filamentMap.mapTable)}`,
        );
        await (printerApi as MoonrakerApi).startPrintWithFilamentMap(fileName, filamentMap);
      }
      this.logger.log(`Successfully submitted job ${jobId} to printer ${printerId}`);

      if (queuePosition !== null && queuePosition !== undefined) {
        const job = await this.printJobRepository.findOne({ where: { id: jobId } });
        if (job?.queuePosition === queuePosition) {
          job.queuePosition = null;
          await this.printJobRepository.save(job);
          await this.compactQueuePositions(printerId, queuePosition);
          this.logger.log(`Removed job ${jobId} from queue after successful submission`);
        }
      }
    } catch (error) {
      if (isUploadTimeout(error) && fileStorageId) {
        const recovered = await this.recoverTimedOutUpload(printerId, fileName, fileStorageId, filamentMap).catch(
          (recoveryError) => {
            this.logger.error(`Could not check the timed out upload of job ${jobId}`, recoveryError);
            return null;
          },
        );
        if (recovered) {
          await this.handleRecoveredSubmission(printerId, jobId, fileName, queuePosition, recovered);
          return;
        }
      }
      await this.handleSubmissionFailure(printerId, jobId, fileName, queuePosition, error);
      throw error;
    }
  }

  /** Time between the checks of an upload that timed out, and how many checks are done (about a minute) */
  static uploadRecoveryDelayMs = 10_000;
  static uploadRecoveryAttempts = 6;

  /**
   * An upload that timed out may still have reached the printer (slow answer of the printer, analysis of a big file).
   * Checks for a while whether the printer started it or has the complete file, and starts it in that case.
   * Returns how it was recovered, or null when the file did not arrive or the printer is busy with another file.
   */
  private async recoverTimedOutUpload(
    printerId: number,
    fileName: string,
    fileStorageId: string,
    filamentMap?: FilamentMapStartOptions,
  ): Promise<"started" | "startedAfterCheck" | null> {
    const printerApi = this.printerApiFactory.getById(printerId);
    if (printerApi.type !== OctoprintType && printerApi.type !== MoonrakerType) return null;

    const expectedSize = this.fileStorageService.getFileSize(fileStorageId);
    const withFilamentMap = !!filamentMap && printerApi.type === MoonrakerType;
    const baseName = (path?: string | null) => (path ?? "").split("/").pop();
    let completeBefore = false;

    this.logger.warn(`Upload of ${fileName} to printer ${printerId} timed out, checking whether it arrived`);
    for (let attempt = 0; attempt < PrintQueueService.uploadRecoveryAttempts; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, PrintQueueService.uploadRecoveryDelayMs));

      const events = await this.printerEventsCache.getPrinterSocketEvents(printerId);
      const current = events?.current?.payload;
      const flags = current?.state?.flags;
      const busy = !!(flags?.printing || flags?.paused || flags?.pausing || flags?.cancelling);
      const printingFile = baseName(current?.job?.file?.path || current?.job?.file?.name);
      if (busy) {
        if (printingFile === baseName(fileName)) return "started";
        if (printingFile) {
          this.logger.warn(`Printer ${printerId} is printing ${printingFile}, not starting ${fileName}`);
          return null;
        }
        continue;
      }

      const file = await printerApi.getFile(fileName).catch(() => null);
      const complete = !!file && !file.dir && file.size === expectedSize;
      // Seen complete twice: the printer had the time to start it on its own and did not
      if (complete && (completeBefore || withFilamentMap)) {
        this.logger.log(`${fileName} arrived complete on printer ${printerId}, starting it`);
        if (withFilamentMap) {
          await (printerApi as MoonrakerApi).startPrintWithFilamentMap(fileName, filamentMap!);
        } else {
          await printerApi.startPrint(fileName);
        }
        return "startedAfterCheck";
      }
      completeBefore = complete;
    }
    return null;
  }

  /** The upload timed out but the print started: the job leaves the queue as after a normal submission */
  private async handleRecoveredSubmission(
    printerId: number,
    jobId: number,
    fileName: string,
    queuePosition: number | null | undefined,
    how: "started" | "startedAfterCheck",
  ) {
    const printerName = await this.getPrinterName(printerId).catch(() => `printer ${printerId}`);
    this.logger.log(`Job ${jobId} (${fileName}) printing on ${printerName} after an upload timeout (${how})`);
    if (queuePosition !== null && queuePosition !== undefined) {
      const job = await this.printJobRepository.findOne({ where: { id: jobId } });
      if (job?.queuePosition === queuePosition) {
        job.queuePosition = null;
        await this.printJobRepository.save(job);
        await this.compactQueuePositions(printerId, queuePosition);
      }
    }
    await this.notificationService.create({
      level: "warning",
      code: "submitRecovered",
      message: `The upload of ${fileName} to ${printerName} timed out, but the file arrived and the print started.`,
      params: { fileName, printerName, startedByServer: how === "startedAfterCheck" },
      printerId,
      jobId,
    });
  }

  /**
   * A submission that failed in the background: the job goes back to its place in the queue (it was taken out when
   * submitting) or, when it was not queued, is marked FAILED; the reason is logged and sent to the notifications.
   */
  private async handleSubmissionFailure(
    printerId: number,
    jobId: number,
    fileName: string,
    queuePosition: number | null | undefined,
    error: unknown,
  ) {
    const reason = submissionErrorReason(error);
    const printerName = await this.getPrinterName(printerId).catch(() => `printer ${printerId}`);
    this.logger.error(`Failed to submit job ${jobId} (${fileName}) to ${printerName}: ${reason}`);

    let requeuedAt: number | null = null;
    try {
      const job = await this.printJobRepository.findOne({ where: { id: jobId } });
      if (job) {
        job.statusReason = `Print submission failed: ${reason}`;
        if (queuePosition !== null && queuePosition !== undefined && job.queuePosition === null) {
          const maxPosition = await this.getMaxQueuePosition(printerId);
          requeuedAt = Math.min(queuePosition, (maxPosition ?? -1) + 1);
          await this.shiftQueuePositions(printerId, requeuedAt);
          job.queuePosition = requeuedAt;
          job.status = "QUEUED";
          job.startedAt = null;
          job.endedAt = null;
        } else {
          job.status = "FAILED";
          job.endedAt = new Date();
        }
        await this.printJobRepository.save(job);
        this.logger.log(
          requeuedAt !== null
            ? `Job ${jobId} back in the queue of ${printerName} at position ${requeuedAt}`
            : `Job ${jobId} marked FAILED`,
        );
      }
    } catch (updateError) {
      this.logger.error(`Failed to update job ${jobId} status after submission error`, updateError);
    }

    await this.notificationService.create({
      level: "error",
      code: "submitFailed",
      message:
        `${fileName} could not be sent to ${printerName}: ${reason}.` +
        (requeuedAt !== null ? ` It is back in the queue (position ${requeuedAt}).` : ""),
      params: { fileName, printerName, reason, requeuedAt },
      printerId,
      jobId,
    });
  }
}

export function isUploadTimeout(error: unknown): boolean {
  const err = error as any;
  return err?.code === "ECONNABORTED" || err?.code === "ETIMEDOUT" || /timeout/i.test(err?.message ?? "");
}

/** The reason of a failed submission, with the answer of the printer when there is one */
export function submissionErrorReason(error: unknown): string {
  const err = error as any;
  const data = err?.response?.data;
  const answer = typeof data === "string" ? data : (data?.error?.message ?? data?.error ?? data?.message ?? null);
  const status = err?.response?.status;
  const base = isUploadTimeout(error) ? "Upload timed out" : err?.message;
  const parts = [base || "Unknown error"];
  if (status) parts.push(`HTTP ${status}`);
  if (answer && typeof answer === "string" && answer !== base) parts.push(answer.slice(0, 200));
  return parts.join(" - ");
}
