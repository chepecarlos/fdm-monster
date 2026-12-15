import EventEmitter2 from "eventemitter2";
import { LoggerService } from "@/handlers/logger";
import type { ILoggerFactory } from "@/handlers/logger-factory";
import { TaskService } from "@/services/interfaces/task.interfaces";
import { NotificationService } from "@/services/orm/notification.service";
import { PrinterCache } from "@/state/printer.cache";
import { PrinterSocketStore } from "@/state/printer-socket.store";
import { PrinterEventsCache } from "@/state/printer-events.cache";
import { API_STATE } from "@/shared/dtos/api-state.type";

interface PrinterWatchState {
  /** Last time the printer answered */
  lastOnline: number | null;
  offlineNotified: boolean;
  paused: boolean;
}

/**
 * Sends to the notification center what happens on the printers while nobody is watching: prints that finished,
 * failed or were cancelled, prints that paused (filament runout, a problem or a user) and printers that stopped
 * answering for a while (and came back).
 */
export class PrinterNotificationsTask implements TaskService {
  /** A printer that does not answer for this long is reported offline (short hiccups are ignored) */
  static offlineAfterMs = 2 * 60 * 1000;
  /** The same print event (printer, file and kind) is reported once in this time, a repeated event is dropped */
  static repeatWindowMs = 60 * 1000;

  private readonly logger: LoggerService;
  private readonly printers = new Map<number, PrinterWatchState>();
  private readonly lastPrintEvents = new Map<string, number>();

  constructor(
    loggerFactory: ILoggerFactory,
    eventEmitter2: EventEmitter2,
    private readonly notificationService: NotificationService,
    private readonly printerCache: PrinterCache,
    private readonly printerSocketStore: PrinterSocketStore,
    private readonly printerEventsCache: PrinterEventsCache,
  ) {
    this.logger = loggerFactory(PrinterNotificationsTask.name);

    eventEmitter2.on("printJob.completed", (event) => this.safely(() => this.onPrintCompleted(event)));
    eventEmitter2.on("printJob.failed", (event) => this.safely(() => this.onPrintFailed(event)));
    eventEmitter2.on("printJob.cancelled", (event) => this.safely(() => this.onPrintCancelled(event)));
  }

  private safely(action: () => Promise<void>) {
    action().catch((error) => this.logger.error("Could not create a printer notification", error));
  }

  /** False when the same event of the same print was already reported a moment ago */
  isNewPrintEvent(code: string, printerId: number, fileName: string, now = Date.now()) {
    for (const [key, at] of this.lastPrintEvents) {
      if (now - at >= PrinterNotificationsTask.repeatWindowMs) this.lastPrintEvents.delete(key);
    }
    const key = `${code}:${printerId}:${fileName}`;
    if (this.lastPrintEvents.has(key)) return false;
    this.lastPrintEvents.set(key, now);
    return true;
  }

  private async printerName(printerId: number) {
    const printer = await this.printerCache.getCachedPrinterOrThrowAsync(printerId).catch(() => null);
    return printer?.name ?? `printer ${printerId}`;
  }

  async onPrintCompleted(event: { jobId: number; printerId: number; fileName: string; actualTimeSeconds?: number }) {
    if (!this.isNewPrintEvent("printFinished", event.printerId, event.fileName)) return;
    const printerName = await this.printerName(event.printerId);
    const durationSeconds = event.actualTimeSeconds ? Math.round(event.actualTimeSeconds) : null;
    await this.notificationService.create({
      level: "info",
      code: "printFinished",
      message: `${event.fileName} finished on ${printerName}.`,
      params: { fileName: event.fileName, printerName, durationSeconds },
      printerId: event.printerId,
      jobId: event.jobId,
    });
  }

  async onPrintFailed(event: { jobId: number; printerId: number; fileName: string; reason?: string }) {
    // OctoPrint and Klipper report a cancelled print as a failure with this reason
    if (/^cancel/i.test(event.reason ?? "")) {
      return this.onPrintCancelled(event);
    }
    if (!this.isNewPrintEvent("printFailed", event.printerId, event.fileName)) return;
    const printerName = await this.printerName(event.printerId);
    const reason = event.reason || "Error";
    await this.notificationService.create({
      level: "error",
      code: "printFailed",
      message: `${event.fileName} failed on ${printerName}: ${reason}.`,
      params: { fileName: event.fileName, printerName, reason },
      printerId: event.printerId,
      jobId: event.jobId,
    });
  }

  async onPrintCancelled(event: { jobId: number; printerId: number; fileName: string }) {
    if (!this.isNewPrintEvent("printCancelled", event.printerId, event.fileName)) return;
    const printerName = await this.printerName(event.printerId);
    await this.notificationService.create({
      level: "warning",
      code: "printCancelled",
      message: `${event.fileName} was cancelled on ${printerName}.`,
      params: { fileName: event.fileName, printerName },
      printerId: event.printerId,
      jobId: event.jobId,
    });
  }

  async run() {
    const printers = await this.printerCache.listCachedPrinters(false);
    const seen = new Set<number>();
    for (const printer of printers) {
      seen.add(printer.id);
      try {
        await this.checkPrinter(printer.id, printer.name);
      } catch (error) {
        this.logger.error(`Could not check printer ${printer.id} for notifications`, error);
      }
    }
    // Disabled or deleted printers are forgotten (re-enabling one does not report it offline)
    for (const id of [...this.printers.keys()]) {
      if (!seen.has(id)) this.printers.delete(id);
    }
  }

  async checkPrinter(printerId: number, printerName: string, now = Date.now()) {
    let state = this.printers.get(printerId);
    const firstCheck = !state;
    if (!state) {
      state = { lastOnline: null, offlineNotified: false, paused: false };
      this.printers.set(printerId, state);
    }

    const online = this.printerSocketStore.getPrinterSocket(printerId)?.apiState === API_STATE.responding;
    if (online) {
      if (state.offlineNotified) {
        state.offlineNotified = false;
        await this.notificationService.create({
          level: "info",
          code: "printerOnline",
          message: `${printerName} is answering again.`,
          params: { printerName },
          printerId,
        });
      }
      state.lastOnline = now;
    } else if (
      // Only printers that were seen online: one that never connected (or a demo) is not reported every boot
      state.lastOnline !== null &&
      !state.offlineNotified &&
      now - state.lastOnline >= PrinterNotificationsTask.offlineAfterMs
    ) {
      state.offlineNotified = true;
      await this.notificationService.create({
        level: "warning",
        code: "printerOffline",
        message: `${printerName} has not answered for ${Math.round((now - state.lastOnline) / 60000)} minutes.`,
        params: { printerName, minutes: Math.round((now - state.lastOnline) / 60000) },
        printerId,
      });
    }

    if (!online) {
      if (firstCheck) state.paused = true; // unknown: do not report a pause found when it answers
      return;
    }
    const events = await this.printerEventsCache.getPrinterSocketEvents(printerId);
    const current = events?.current?.payload;
    const paused = !!current?.state?.flags?.paused;
    // A print already paused when the server starts was reported before the restart
    if (paused && !state.paused && !firstCheck) {
      const fileName = (current?.job?.file?.path || current?.job?.file?.name || "").split("/").pop() || null;
      await this.notificationService.create({
        level: "warning",
        code: "printPaused",
        message: `${fileName ?? "The print"} paused on ${printerName}. It may be out of filament or need attention.`,
        params: { printerName, fileName },
        printerId,
      });
    }
    state.paused = paused;
  }
}
