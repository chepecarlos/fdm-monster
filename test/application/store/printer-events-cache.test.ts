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
});
