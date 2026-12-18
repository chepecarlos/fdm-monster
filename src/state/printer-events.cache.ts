import { KeyDiffCache } from "@/utils/cache/key-diff.cache";
import { printerEvents, PrintersDeletedEvent } from "@/constants/event.constants";
import EventEmitter2 from "eventemitter2";
import { WsMessage, messages, type OctoPrintEventDto } from "@/services/octoprint/dto/octoprint-event.dto";
import { MR_WsMessage, type MoonrakerEventDto } from "@/services/moonraker/constants/moonraker-event.dto";
import type { PrinterObjectsQueryDto } from "@/services/moonraker/dto/objects/printer-objects-query.dto";
import { SubscriptionType } from "@/services/moonraker/moonraker-websocket.adapter";
import { octoPrintEvent } from "@/services/octoprint/octoprint-websocket.adapter";
import { moonrakerEvent } from "@/services/moonraker/constants/moonraker.constants";
import { prusaLinkEvent } from "@/services/prusa-link/constants/prusalink.constants";
import type { PrusaLinkEventDto } from "@/services/prusa-link/constants/prusalink-event.dto";
import { bambuEvent, type BambuEventDto } from "@/services/bambu/bambu-mqtt.adapter";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { LoggerService } from "@/handlers/logger";
import { PrintJobService } from "@/services/orm/print-job.service";
import { PrinterCache } from "@/state/printer.cache";
import { PrinterThumbnailCache } from "@/state/printer-thumbnail.cache";
import type { CurrentMessageDto } from "@/services/octoprint/dto/websocket/current-message.dto";

export type WsMessageWithoutEventAndPlugin = Exclude<WsMessage, "event" | "plugin">;
export type PrinterEventsCacheDto = Record<WsMessageWithoutEventAndPlugin, any>;

export class PrinterEventsCache extends KeyDiffCache<PrinterEventsCacheDto> {
  private readonly logger: LoggerService;

  // Last Klipper print state per printer, to close a job once when the print ends
  private klipperStates = new Map<number, string>();

  // The printers report their state several times per second. Marking the job started (a database query and a
  // thumbnail read from disk) and saving its progress happen only on a change, or once a minute to catch up with
  // anything else that changed the job meanwhile.
  private static readonly REMARK_MS = 60_000;
  private startedMarks = new Map<number, { file: string; at: number }>();
  private progressMarks = new Map<number, { value: number; at: number }>();

  constructor(
    private readonly eventEmitter2: EventEmitter2,
    loggerFactory: ILoggerFactory,
    private readonly printJobService: PrintJobService,
    private readonly printerCache: PrinterCache,
    private readonly printerThumbnailCache: PrinterThumbnailCache,
  ) {
    super();

    this.logger = loggerFactory(PrinterEventsCache.name);
    this.subscribeToEvents();
  }

  async deletePrinterSocketEvents(id: number) {
    await this.deleteKeyValue(id, true);
  }

  async getPrinterSocketEvents(id: number) {
    return this.keyValueStore.get(id);
  }

  async getOrCreateEvents(printerId: number) {
    let ref = await this.getValue(printerId);
    if (!ref) {
      ref = {
        connected: null,
        reauthRequired: null,
        // slicingProgress: null,
        notify_status_update: null,
        current: null,
        history: null,
        // timelapse: null,
        // event: {},
        // plugin: {},
        API_STATE_UPDATED: null,
        WS_CLOSED: null,
        WS_ERROR: null,
        WS_OPENED: null,
        WS_STATE_UPDATED: null,
      };
      await this.setKeyValue(printerId, ref);
    }
    return ref;
  }

  async setEvent(printerId: number, label: WsMessageWithoutEventAndPlugin, payload: any) {
    const ref = await this.getOrCreateEvents(printerId);
    ref[label] = {
      payload,
      receivedAt: Date.now(),
    };
    await this.setKeyValue(printerId, ref);
  }

  async setEventPartial(
    printerId: number,
    label: WsMessageWithoutEventAndPlugin,
    payload: any,
    keysToUpdate: string[],
  ) {
    const ref = await this.getOrCreateEvents(printerId);
    if (!ref[label]) {
      ref[label] = {
        payload: {},
        receivedAt: Date.now(),
      };
    }

    for (const key of keysToUpdate) {
      ref[label].payload[key] = payload[key];
    }

    ref[label].receivedAt = Date.now();
    await this.setKeyValue(printerId, ref);
  }

  private async handlePrintersDeleted(event: PrintersDeletedEvent) {
    await this.deleteKeysBatch(event.printerIds);
  }

  private subscribeToEvents() {
    this.eventEmitter2.on(octoPrintEvent("*"), (e) => this.onOctoPrintSocketMessage(e));
    this.eventEmitter2.on(moonrakerEvent("*"), (e) => this.onMoonrakerSocketMessage(e));
    this.eventEmitter2.on(prusaLinkEvent("*"), (e) => this.onPrusaLinkPollMessage(e));
    this.eventEmitter2.on(bambuEvent("*"), (e) => this.onBambuSocketMessage(e));
    this.eventEmitter2.on(printerEvents.printersDeleted, this.handlePrintersDeleted.bind(this));
  }

  private async getPrinterName(printerId: number): Promise<string | undefined> {
    try {
      const printer = await this.printerCache.getValue(printerId);
      return printer?.name;
    } catch (error) {
      this.logger.debug(`Could not get printer name for ${printerId}: ${error}`);
      return undefined;
    }
  }

  private shouldMarkStarted(printerId: number, file: string): boolean {
    const now = Date.now();
    const last = this.startedMarks.get(printerId);
    if (last && last.file === file && now - last.at < PrinterEventsCache.REMARK_MS) return false;
    this.startedMarks.set(printerId, { file, at: now });
    return true;
  }

  private shouldMarkProgress(printerId: number, progress: number): boolean {
    const now = Date.now();
    const value = Math.round(progress);
    const last = this.progressMarks.get(printerId);
    if (last && last.value === value && now - last.at < PrinterEventsCache.REMARK_MS) return false;
    this.progressMarks.set(printerId, { value, at: now });
    return true;
  }

  /** The print ended or the printer is not printing: the next print is marked right away. */
  private forgetMarks(printerId: number) {
    this.startedMarks.delete(printerId);
    this.progressMarks.delete(printerId);
  }

  private async onOctoPrintSocketMessage(e: OctoPrintEventDto) {
    const printerId = e.printerId;
    if ((e.event as string) === "event" && (e.payload as any)?.type) {
      return await this.onOctoPrintPrintEvent(printerId, e.payload as any);
    }
    if (e.event === messages.current && e.payload) {
      const payload = e.payload as CurrentMessageDto;

      const keysToUpdate = ["state", "job", "progress", "currentZ", "offsets", "resends"];

      if (Array.isArray(payload.temps) && payload.temps.length > 0) {
        keysToUpdate.push("temps");
      }

      await this.setEventPartial(printerId, messages.current, payload, keysToUpdate);

      const flags = payload?.state?.flags;
      const filePath = payload?.job?.file?.path;
      const completion = payload?.progress?.completion;

      // While cancelling (or finishing, or on error) OctoPrint still reports printing: starting a job then would
      // create a new job on every message, each one failed right away below
      const ending = flags?.cancelling || flags?.finishing || flags?.error;
      if (!flags?.printing || ending) this.forgetMarks(printerId);
      if (flags?.printing && !ending && filePath && this.shouldMarkStarted(printerId, filePath)) {
        const printerName = await this.getPrinterName(printerId);
        const job = await this.printJobService.markStarted(printerId, filePath, printerName);

        if (job) {
          await this.printerThumbnailCache.handleJobStarted(printerId, job.id);
        }

        if (job && !job.fileStorageId && job.analysisState === "NOT_ANALYZED") {
          this.logger.log(`Job ${job.id} has no local file - triggering download and analysis`);
          await this.printJobService.triggerFileAnalysis(job.id);
        }

        // Update metadata from OctoPrint job data if available (as fallback)
        if (job && !job.metadata?.gcodePrintTimeSeconds) {
          const estimatedTime = payload?.job?.estimatedPrintTime;
          const filament = payload?.job?.filament?.tool0;

          await this.printJobService.updateJobMetadata(printerId, filePath, {
            gcodePrintTimeSeconds: estimatedTime ? Math.round(estimatedTime) : null,
            nozzleDiameterMm: null,
            filamentDiameterMm: null,
            filamentDensityGramsCm3: null,
            filamentUsedMm: filament?.length ? Math.round(filament.length) : null,
            filamentUsedCm3: filament?.volume ? Math.round(filament.volume * 100) / 100 : null,
            filamentUsedGrams: null,
            totalFilamentUsedGrams: null,
          });
        }
      }
      if (typeof completion === "number" && filePath && this.shouldMarkProgress(printerId, completion)) {
        await this.printJobService.markProgress(printerId, filePath, completion);
      }
      if ((flags?.finishing || flags?.error || flags?.cancelling) && filePath) {
        if (flags?.finishing) {
          const job = await this.printJobService.markFinished(printerId, filePath);
          if (job) {
            await this.printerThumbnailCache.handleJobCompleted(printerId, job.id);
          }
        } else if (flags?.cancelling) {
          await this.printJobService.markFailed(printerId, filePath, "Cancelled");
        } else {
          await this.printJobService.markFailed(printerId, filePath, "Error");
        }
      }
    }
  }

  /**
   * OctoPrint's own print events. The "finishing" flag of the current message lasts very little and is often missed,
   * which left finished prints as PRINTING forever: PrintDone, PrintFailed and PrintCancelled close the job too.
   */
  private async onOctoPrintPrintEvent(printerId: number, event: { type: string; payload?: any }) {
    const filePath = event.payload?.path ?? event.payload?.name;
    if (!filePath) return;
    if (["PrintDone", "PrintCancelled", "PrintFailed"].includes(event.type)) this.forgetMarks(printerId);

    if (event.type === "PrintDone") {
      const job = await this.printJobService.markFinished(printerId, filePath);
      if (job) {
        await this.printerThumbnailCache.handleJobCompleted(printerId, job.id);
      }
    } else if (event.type === "PrintCancelled") {
      await this.printJobService.markFailed(printerId, filePath, "Cancelled");
    } else if (event.type === "PrintFailed" && event.payload?.reason !== "cancelled") {
      // A cancel sends PrintCancelled and then PrintFailed with reason "cancelled": handled above
      await this.printJobService.markFailed(printerId, filePath, "Error");
    }
  }

  private async onMoonrakerSocketMessage(
    e: MoonrakerEventDto<MR_WsMessage, PrinterObjectsQueryDto<SubscriptionType | null>>,
  ) {
    const printerId = e.printerId;
    const eventType = e.event;
    // https://github.com/mainsail-crew/mainsail/blob/fa61d4ef92 97426a404dd845a1a4d5e4525c43dc/src/components/panels/StatusPanel.vue#L199
    if ([messages.notify_status_update, messages.current].includes(eventType as any)) {
      await this.setEvent(printerId, eventType as "notify_status_update" | "current", e.payload);
      const payload = e.payload as any;
      // notify_status_update carries the Klipper objects themselves (print_stats, display_status, ...);
      // "current" is the FDM Monster summary and has no print_stats
      const status = payload?.print_stats ? payload : (payload?.status ?? payload?.result ?? {});
      const filename = status?.print_stats?.filename;
      const progress = status?.display_status?.progress ?? status?.print_stats?.progress;
      const state = status?.print_stats?.state;
      // Klipper stays "complete" (or "cancelled", "error") until the next print: act on the change only
      const previousState = this.klipperStates.get(printerId);
      if (state) this.klipperStates.set(printerId, state);
      const stateChanged = previousState !== state;
      if (state && state !== "printing") this.forgetMarks(printerId);
      if (state === "printing" && filename && this.shouldMarkStarted(printerId, filename)) {
        const printerName = await this.getPrinterName(printerId);
        const job = await this.printJobService.markStarted(printerId, filename, printerName);

        if (job) {
          await this.printerThumbnailCache.handleJobStarted(printerId, job.id);
        }

        if (job && !job.fileStorageId && job.analysisState === "NOT_ANALYZED") {
          this.logger.log(`Job ${job.id} has no local file - triggering download and analysis`);
          await this.printJobService.triggerFileAnalysis(job.id);
        }
      }
      if (typeof progress === "number" && filename && this.shouldMarkProgress(printerId, progress * 100)) {
        await this.printJobService.markProgress(printerId, filename, Math.round(progress * 100));
      }
      if (["complete", "cancelled", "error"].includes(state) && filename && stateChanged) {
        if (state === "complete") {
          const job = await this.printJobService.markFinished(printerId, filename);
          // Update printer thumbnail from completed job
          if (job) {
            await this.printerThumbnailCache.handleJobCompleted(printerId, job.id);
          }
        } else {
          await this.printJobService.markFailed(printerId, filename, state);
        }
      }
    }
  }

  private async onPrusaLinkPollMessage(e: PrusaLinkEventDto) {
    const printerId = e.printerId;
    if (e.event === messages.current) {
      await this.setEvent(printerId, messages.current, e.payload);
      const payload = e.payload as any;
      const state = payload?.state;
      const filename = payload?.job?.file?.path ?? payload?.job?.file?.display;
      const completion = payload?.progress?.completion;
      if (state && state !== "Printing") this.forgetMarks(printerId);
      if (state === "Printing" && filename && this.shouldMarkStarted(printerId, filename)) {
        const printerName = await this.getPrinterName(printerId);
        const job = await this.printJobService.markStarted(printerId, filename, printerName);

        if (job) {
          await this.printerThumbnailCache.handleJobStarted(printerId, job.id);
        }

        // Trigger file download and analysis if needed
        if (job && !job.fileStorageId && job.analysisState === "NOT_ANALYZED") {
          this.logger.log(`Job ${job.id} has no local file - triggering download and analysis`);
          await this.printJobService.triggerFileAnalysis(job.id);
        }
      }
      if (typeof completion === "number" && filename && this.shouldMarkProgress(printerId, completion)) {
        await this.printJobService.markProgress(printerId, filename, completion);
      }
      // PrusaLink states: "Printing", "Finished", "Stopped", "Error", "Operational", "Ready"
      if (state === "Finished" && filename) {
        const job = await this.printJobService.markFinished(printerId, filename);
        // Update printer thumbnail from completed job
        if (job) {
          await this.printerThumbnailCache.handleJobCompleted(printerId, job.id);
        }
      } else if (["Stopped", "Error"].includes(state) && filename) {
        await this.printJobService.markFailed(printerId, filename, state);
      }
    }
  }

  private async onBambuSocketMessage(e: BambuEventDto) {
    const printerId = e.printerId;
    if (!printerId) {
      this.logger.warn("Received Bambu event without printerId", e);
      return;
    }

    if (e.event === messages.current) {
      await this.setEvent(printerId, messages.current, e.payload);
      const payload = e.payload as any;
      const print = payload?.print;
      const percent = print?.mc_percent;
      const filename = print?.gcode_file || print?.subtask_name;
      const stage = print?.mc_print_stage;
      const state = print?.gcode_state;

      if (state === "PRINTING" && filename) {
        const printerName = await this.getPrinterName(printerId);
        const job = await this.printJobService.markStarted(printerId, filename, printerName);

        // Update printer thumbnail from this job
        if (job) {
          await this.printerThumbnailCache.handleJobStarted(printerId, job.id);
        }

        // Trigger file download and analysis if needed
        if (job && !job.fileStorageId && job.analysisState === "NOT_ANALYZED") {
          this.logger.log(`Job ${job.id} has no local file - triggering download and analysis`);
          await this.printJobService.triggerFileAnalysis(job.id);
        }

        // Update metadata from Bambu MQTT data if job was just created and has no metadata (as fallback)
        if (job && !job.metadata?.gcodePrintTimeSeconds) {
          const remainingMinutes = print?.mc_remaining_time;
          const totalLayers = print?.total_layer_num;
          // mc_remaining_time is in minutes, convert to seconds
          const estimatedSeconds = remainingMinutes ? remainingMinutes * 60 : null;

          // Try to get filament diameter from AMS tray data
          const tray = print?.ams?.tray_now ? print?.vt_tray : print?.ams?.ams?.[0]?.tray?.[0];
          const filamentDiameter = tray?.tray_diameter ? parseFloat(tray.tray_diameter) : null;

          await this.printJobService.updateJobMetadata(printerId, filename, {
            gcodePrintTimeSeconds: estimatedSeconds,
            nozzleDiameterMm: null, // Not available in MQTT
            filamentDiameterMm: filamentDiameter,
            filamentDensityGramsCm3: null,
            filamentUsedMm: null,
            filamentUsedCm3: null,
            filamentUsedGrams: null,
            totalFilamentUsedGrams: null,
          });
        }
      }
      if (typeof percent === "number" && filename) {
        await this.printJobService.markProgress(printerId, filename, percent);
      }
      if (state === "FINISHED" && filename) {
        const job = await this.printJobService.markFinished(printerId, filename);
        // Update printer thumbnail from completed job
        if (job) {
          await this.printerThumbnailCache.handleJobCompleted(printerId, job.id);
        }
      } else if (state === "IDLE") {
        // Bambu printers go to IDLE when print is cancelled/stopped (they don't send "CANCELLED" state)
        // Check if there's an active print job - if so, it was cancelled
        const activeJob = await this.printJobService.getActivePrintJob(printerId);
        if (activeJob && activeJob.status === "PRINTING") {
          this.logger.log(`Print job ${activeJob.id} transitioned to IDLE - marking as cancelled`);
          await this.printJobService.handlePrintCancelled(printerId, "Print stopped");
        }
      } else if (state === "ERROR" && filename) {
        await this.printJobService.markFailed(printerId, filename, "Error");
      }
    }
  }
}
