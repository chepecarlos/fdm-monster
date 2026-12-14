import { FileUploadTrackerCache } from "@/state/file-upload-tracker.cache";
import EventEmitter2 from "eventemitter2";
import { uploadDoneEvent, uploadProgressEvent } from "@/constants/event.constants";

describe(FileUploadTrackerCache.name, () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const create = () => {
    const eventEmitter2 = new EventEmitter2({ wildcard: true });
    return { cache: new FileUploadTrackerCache((() => logger) as any, eventEmitter2), eventEmitter2 };
  };

  afterEach(() => vi.useRealTimers());

  it("tracks an upload by file name with its progress", () => {
    const { cache, eventEmitter2 } = create();
    const token = cache.addNamedUploadTracker("part.gcode", 4);

    eventEmitter2.emit(uploadProgressEvent(token), token, { progress: 0.4 });

    expect(cache.getUpload(token)).toMatchObject({
      printerId: 4,
      multerFile: { originalname: "part.gcode" },
      progress: 0.4,
      completed: false,
    });
  });

  it("drops finished uploads after a while", () => {
    vi.useFakeTimers();
    const { cache, eventEmitter2 } = create();
    const done = cache.addNamedUploadTracker("done.gcode", 1);
    const running = cache.addNamedUploadTracker("running.gcode", 2);
    eventEmitter2.emit(uploadDoneEvent(done), done);

    expect(cache.getUploads().current).toHaveLength(2);
    vi.advanceTimersByTime(FileUploadTrackerCache.finishedUploadRetentionMs + 1);
    expect(cache.getUploads().current.map((u) => u.correlationToken)).toEqual([running]);
  });
});
