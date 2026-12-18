import { PrinterEventsCache } from "@/state/printer-events.cache";
import EventEmitter2 from "eventemitter2";

describe(PrinterEventsCache.name, () => {
  let printJobService: Record<string, ReturnType<typeof vi.fn>>;
  let cache: PrinterEventsCache;

  beforeEach(() => {
    printJobService = {
      markStarted: vi.fn(async () => ({ id: 1, fileStorageId: 1, analysisState: "ANALYZED", metadata: {} })),
      markProgress: vi.fn(async () => null),
      markFinished: vi.fn(async () => null),
      markFailed: vi.fn(async () => null),
      updateJobMetadata: vi.fn(async () => undefined),
    };
    cache = new PrinterEventsCache(
      new EventEmitter2(),
      () => ({ log: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() }) as any,
      printJobService as any,
      { getValue: vi.fn(async () => ({ name: "CoreOne" })) } as any,
      { handleJobStarted: vi.fn(), handleJobCompleted: vi.fn() } as any,
    );
  });

  const current = (flags: Record<string, boolean>) =>
    (cache as any).onOctoPrintSocketMessage({
      printerId: 4,
      event: "current",
      payload: { state: { flags }, job: { file: { path: "box.gcode" } }, progress: { completion: 10 } },
    });

  it("starts the job of an OctoPrint print", async () => {
    await current({ printing: true });

    expect(printJobService.markStarted).toHaveBeenCalledWith(4, "box.gcode", "CoreOne");
    expect(printJobService.markFailed).not.toHaveBeenCalled();
  });

  it("does not start a new job on every message while OctoPrint is cancelling", async () => {
    // OctoPrint reports printing and cancelling together until the cancel is done
    for (let i = 0; i < 5; i++) {
      await current({ printing: true, cancelling: true });
    }

    expect(printJobService.markStarted).not.toHaveBeenCalled();
    expect(printJobService.markFailed).toHaveBeenCalledWith(4, "box.gcode", "Cancelled");
  });

  it("does not start a job while OctoPrint is finishing or in error", async () => {
    await current({ printing: true, finishing: true });
    await current({ printing: true, error: true });

    expect(printJobService.markStarted).not.toHaveBeenCalled();
    expect(printJobService.markFinished).toHaveBeenCalledTimes(1);
    expect(printJobService.markFailed).toHaveBeenCalledWith(4, "box.gcode", "Error");
  });

  const octoPrintEvent = (type: string, payload: any) =>
    (cache as any).onOctoPrintSocketMessage({ printerId: 4, event: "event", payload: { type, payload } });

  it("closes an OctoPrint job on its PrintDone event", async () => {
    await octoPrintEvent("PrintDone", { name: "box.gcode", path: "box.gcode", time: 60 });

    expect(printJobService.markFinished).toHaveBeenCalledWith(4, "box.gcode");
  });

  it("fails an OctoPrint job once when it is cancelled", async () => {
    await octoPrintEvent("PrintCancelled", { path: "box.gcode" });
    await octoPrintEvent("PrintFailed", { path: "box.gcode", reason: "cancelled" });
    await octoPrintEvent("PrintFailed", { path: "other.gcode", reason: "error" });

    expect(printJobService.markFailed).toHaveBeenCalledTimes(2);
    expect(printJobService.markFailed).toHaveBeenCalledWith(4, "box.gcode", "Cancelled");
    expect(printJobService.markFailed).toHaveBeenCalledWith(4, "other.gcode", "Error");
  });

  // The Moonraker adapter sends the Klipper objects themselves as the notify_status_update payload
  const klipper = (state: string, progress: number) =>
    (cache as any).onMoonrakerSocketMessage({
      printerId: 6,
      event: "notify_status_update",
      payload: { print_stats: { state, filename: "Microfono.gcode" }, display_status: { progress } },
    });

  it("follows a Klipper print from start to end, closing it once", async () => {
    await klipper("printing", 0.5);
    expect(printJobService.markStarted).toHaveBeenCalledWith(6, "Microfono.gcode", "CoreOne");
    expect(printJobService.markProgress).toHaveBeenCalledWith(6, "Microfono.gcode", 50);

    // Klipper keeps reporting "complete" until the next print
    await klipper("complete", 1);
    await klipper("complete", 1);
    await klipper("complete", 1);
    expect(printJobService.markFinished).toHaveBeenCalledTimes(1);
    expect(printJobService.markFinished).toHaveBeenCalledWith(6, "Microfono.gcode");
  });

  it("fails a cancelled Klipper print once", async () => {
    await klipper("printing", 0.2);
    await klipper("cancelled", 0.2);
    await klipper("cancelled", 0.2);

    expect(printJobService.markFailed).toHaveBeenCalledTimes(1);
    expect(printJobService.markFailed).toHaveBeenCalledWith(6, "Microfono.gcode", "cancelled");
  });

  it("ignores the FDM Monster summary of a Klipper printer", async () => {
    await (cache as any).onMoonrakerSocketMessage({
      printerId: 6,
      event: "current",
      payload: { state: { flags: { printing: true } }, job: { file: { name: "Microfono.gcode" } } },
    });

    expect(printJobService.markStarted).not.toHaveBeenCalled();
  });
  it("marks a Klipper print started and its progress only on a change, not on every message", async () => {
    for (let i = 0; i < 20; i++) {
      await klipper("printing", 0.5);
    }
    await klipper("printing", 0.51);

    expect(printJobService.markStarted).toHaveBeenCalledTimes(1);
    expect(printJobService.markProgress).toHaveBeenCalledTimes(2);
  });

  it("marks the same file again once it was printed and printed again", async () => {
    await klipper("printing", 0.9);
    await klipper("complete", 1);
    await klipper("printing", 0.01);

    expect(printJobService.markStarted).toHaveBeenCalledTimes(2);
  });

  it("marks an OctoPrint print started only once while it prints", async () => {
    for (let i = 0; i < 10; i++) {
      await current({ printing: true });
    }

    expect(printJobService.markStarted).toHaveBeenCalledTimes(1);
    expect(printJobService.markProgress).toHaveBeenCalledTimes(1);
  });

  it("marks the print started again after a minute, to catch up", async () => {
    vi.useFakeTimers();
    try {
      await klipper("printing", 0.5);
      vi.advanceTimersByTime(61_000);
      await klipper("printing", 0.5);

      expect(printJobService.markStarted).toHaveBeenCalledTimes(2);
      expect(printJobService.markProgress).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
