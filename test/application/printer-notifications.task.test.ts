import { PrinterNotificationsTask } from "@/tasks/printer-notifications.task";
import { API_STATE } from "@/shared/dtos/api-state.type";
import EventEmitter2 from "eventemitter2";

describe(PrinterNotificationsTask.name, () => {
  const created: any[] = [];
  let apiState: string;
  let current: any;
  let task: PrinterNotificationsTask;
  let events: EventEmitter2;

  beforeEach(() => {
    created.length = 0;
    apiState = API_STATE.responding;
    current = { state: { flags: { operational: true, paused: false } }, job: { file: { path: "a/box.gcode" } } };
    events = new EventEmitter2();
    task = new PrinterNotificationsTask(
      () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }) as any,
      events,
      { create: vi.fn(async (n) => created.push(n)) } as any,
      {
        getCachedPrinterOrThrowAsync: vi.fn(async () => ({ name: "MK4s" })),
        listCachedPrinters: vi.fn(async () => [{ id: 1, name: "MK4s" }]),
      } as any,
      { getPrinterSocket: vi.fn(() => ({ apiState })) } as any,
      { getPrinterSocketEvents: vi.fn(async () => ({ current: { payload: current } })) } as any,
    );
  });

  const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("reports finished, failed and cancelled prints", async () => {
    events.emit("printJob.completed", { jobId: 1, printerId: 1, fileName: "box.gcode", actualTimeSeconds: 3600.4 });
    events.emit("printJob.failed", { jobId: 2, printerId: 1, fileName: "box.gcode", reason: "error" });
    events.emit("printJob.failed", { jobId: 3, printerId: 1, fileName: "box.gcode", reason: "Cancelled" });
    await flush();

    expect(created.map((n) => [n.code, n.level])).toEqual([
      ["printFinished", "info"],
      ["printFailed", "error"],
      ["printCancelled", "warning"],
    ]);
    expect(created[0].params).toMatchObject({ printerName: "MK4s", durationSeconds: 3600 });
  });

  it("reports a repeated cancel of the same print once", async () => {
    for (let jobId = 10; jobId < 15; jobId++) {
      events.emit("printJob.failed", { jobId, printerId: 1, fileName: "box.gcode", reason: "Cancelled" });
    }
    events.emit("printJob.failed", { jobId: 20, printerId: 1, fileName: "lid.gcode", reason: "Cancelled" });
    await flush();

    expect(created.map((n) => [n.code, n.jobId])).toEqual([
      ["printCancelled", 10],
      ["printCancelled", 20],
    ]);
  });

  it("reports the same print event again after a while", () => {
    const start = 1_000_000;
    expect(task.isNewPrintEvent("printCancelled", 1, "box.gcode", start)).toBe(true);
    expect(task.isNewPrintEvent("printCancelled", 1, "box.gcode", start + 30_000)).toBe(false);
    expect(task.isNewPrintEvent("printFinished", 1, "box.gcode", start + 30_000)).toBe(true);
    expect(
      task.isNewPrintEvent("printCancelled", 1, "box.gcode", start + PrinterNotificationsTask.repeatWindowMs),
    ).toBe(true);
  });

  it("reports a printer offline after a while, once, and when it is back", async () => {
    const start = 1_000_000;
    await task.checkPrinter(1, "MK4s", start);
    apiState = API_STATE.noResponse;
    await task.checkPrinter(1, "MK4s", start + 60_000);
    expect(created).toHaveLength(0);

    await task.checkPrinter(1, "MK4s", start + PrinterNotificationsTask.offlineAfterMs + 1);
    await task.checkPrinter(1, "MK4s", start + PrinterNotificationsTask.offlineAfterMs * 3);
    expect(created.map((n) => n.code)).toEqual(["printerOffline"]);

    apiState = API_STATE.responding;
    await task.checkPrinter(1, "MK4s", start + PrinterNotificationsTask.offlineAfterMs * 4);
    expect(created.map((n) => n.code)).toEqual(["printerOffline", "printerOnline"]);
  });

  it("never reports a printer that was never online", async () => {
    apiState = API_STATE.noResponse;
    await task.checkPrinter(1, "Demo", 0);
    await task.checkPrinter(1, "Demo", PrinterNotificationsTask.offlineAfterMs * 10);
    expect(created).toHaveLength(0);
  });

  it("reports a print that pauses, but not one already paused at start", async () => {
    current.state.flags.paused = true;
    await task.checkPrinter(1, "MK4s");
    expect(created).toHaveLength(0);

    current.state.flags.paused = false;
    await task.checkPrinter(1, "MK4s");
    current.state.flags.paused = true;
    await task.checkPrinter(1, "MK4s");
    await task.checkPrinter(1, "MK4s");
    expect(created.map((n) => n.code)).toEqual(["printPaused"]);
    expect(created[0].params).toMatchObject({ fileName: "box.gcode", printerName: "MK4s" });
  });
});
