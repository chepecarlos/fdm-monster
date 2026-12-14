import { setupTestApp } from "../test-server";
import { createTestPrinter } from "./test-data/create-printer";
import { DITokens } from "@/container.tokens";
import { PrintJobService } from "@/services/orm/print-job.service";
import { PrintQueueService, submissionErrorReason } from "@/services/print-queue.service";
import { NotificationService } from "@/services/orm/notification.service";
import { AppConstants } from "@/server.constants";
import { asValue } from "awilix";
import { Readable } from "node:stream";
import { OctoprintType } from "@/services/printer-api.interface";
import { PrinterEventsCache } from "@/state/printer-events.cache";

describe("Print queue submission failures and notifications", () => {
  let testRequest: any;
  let printJobService: PrintJobService;
  let printQueueService: PrintQueueService;
  let notificationService: NotificationService;
  let printerEventsCache: PrinterEventsCache;
  const queueRoute = `${AppConstants.apiRoute}/print-queue`;
  const notificationsRoute = `${AppConstants.apiRoute}/notifications`;

  const printerApi = {
    type: OctoprintType as number,
    uploadFile: vi.fn().mockResolvedValue(undefined),
    getFile: vi.fn().mockRejectedValue(new Error("Not found")),
    startPrint: vi.fn().mockResolvedValue(undefined),
  };
  const timeoutError = () => Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" });

  beforeAll(async () => {
    const fileStorageService = {
      ensureStorageDirectories: vi.fn().mockResolvedValue(undefined),
      getFilePath: vi.fn().mockReturnValue("/tmp/does-not-matter.gcode"),
      getFileSize: vi.fn().mockReturnValue(100),
      readFileStream: vi.fn().mockImplementation(() => Readable.from([Buffer.from("G28\n")])),
      loadMetadata: vi.fn().mockResolvedValue(null),
    };
    const { request, container } = await setupTestApp(
      false,
      {
        [DITokens.printerApiFactory]: asValue({ getById: vi.fn().mockReturnValue(printerApi) }),
        [DITokens.fileStorageService]: asValue(fileStorageService),
      },
      true,
      false,
    );
    testRequest = request;
    printJobService = container.resolve<PrintJobService>(DITokens.printJobService);
    printQueueService = container.resolve<PrintQueueService>(DITokens.printQueueService);
    notificationService = container.resolve<NotificationService>(DITokens.notificationService);
    printerEventsCache = container.resolve<PrinterEventsCache>(DITokens.printerEventsCache);
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    PrintQueueService.uploadRecoveryDelayMs = 1;
    printerApi.uploadFile.mockReset().mockResolvedValue(undefined);
    printerApi.getFile.mockReset().mockRejectedValue(new Error("Not found"));
    printerApi.startPrint.mockReset().mockResolvedValue(undefined);
    await notificationService.deleteAll();
  });

  const queuedJob = async (printerId: number, fileName: string, copies = 1) => {
    const jobs = [];
    for (let i = 0; i < copies; i++) {
      const job = await printJobService.createPendingJob(printerId, fileName, { fileName, fileFormat: "gcode" } as any);
      job.fileStorageId = "stored-file-id";
      await printJobService.printJobRepository.save(job);
      await printQueueService.addToQueue(printerId, job.id);
      jobs.push(job);
    }
    return jobs;
  };

  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Condition not met in time");
  };

  it("refuses to submit to a printer that is not ready, keeps the job queued and notifies", async () => {
    const printer = await createTestPrinter(testRequest); // disabled
    const [job] = await queuedJob(printer.id, "refused.gcode");

    const res = await testRequest.post(`${queueRoute}/${printer.id}/submit/${job.id}`).send({});

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: "printerNotReady", state: "Disabled" });
    expect(printerApi.uploadFile).not.toHaveBeenCalled();
    const stored = await printJobService.printJobRepository.findOneBy({ id: job.id });
    expect(stored?.status).toBe("QUEUED");
    expect(stored?.queuePosition).toBe(0);

    const list = await notificationService.list();
    expect(list.items[0]).toMatchObject({
      level: "warning",
      code: "submitRefused",
      printerId: printer.id,
      jobId: job.id,
      params: { fileName: "refused.gcode", state: "Disabled" },
    });
  });

  it("reports OctoPrint not connected to the printer as not ready", async () => {
    const printer = await createTestPrinter(testRequest, false);
    await printerEventsCache.setEvent(printer.id, "current", {
      state: { text: "Offline after error", flags: { operational: false, error: true } },
    } as any);
    const reason = await printQueueService.getPrinterNotReadyReason(printer.id);
    expect(reason).toBe("Disabled");

    vi.spyOn((printQueueService as any).printerRepository, "findOne").mockResolvedValue({ enabled: true });
    expect(await printQueueService.getPrinterNotReadyReason(printer.id)).toBe("Offline after error");
  });

  it("puts a job that failed to upload back in its place in the queue and notifies", async () => {
    const printer = await createTestPrinter(testRequest);
    const [first, second, third] = await queuedJob(printer.id, "copies.gcode", 3);
    vi.spyOn(printQueueService, "getPrinterNotReadyReason").mockResolvedValue(null);
    printerApi.uploadFile.mockRejectedValue(
      Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" }),
    );

    const res = await testRequest.post(`${queueRoute}/${printer.id}/submit/${first.id}`).send({});
    expect(res.status).toBe(200);

    await waitFor(async () => (await notificationService.list()).totalCount > 0);
    const stored = await printJobService.printJobRepository.findOneBy({ id: first.id });
    expect(stored).toMatchObject({ status: "QUEUED", queuePosition: 0, startedAt: null });
    expect(stored?.statusReason).toContain("Upload timed out");
    expect((await printJobService.printJobRepository.findOneBy({ id: second.id }))?.queuePosition).toBe(1);
    expect((await printJobService.printJobRepository.findOneBy({ id: third.id }))?.queuePosition).toBe(2);

    const list = await notificationService.list();
    expect(list.unreadCount).toBe(1);
    expect(list.items[0]).toMatchObject({
      level: "error",
      code: "submitFailed",
      params: { fileName: "copies.gcode", reason: "Upload timed out", requeuedAt: 0 },
    });
  });

  it("starts the print when a timed out upload arrived complete", async () => {
    const printer = await createTestPrinter(testRequest);
    const [first, second] = await queuedJob(printer.id, "slow.gcode", 2);
    vi.spyOn(printQueueService, "getPrinterNotReadyReason").mockResolvedValue(null);
    printerApi.uploadFile.mockRejectedValue(timeoutError());
    printerApi.getFile.mockResolvedValue({ path: "slow.gcode", size: 100, date: null, dir: false });

    const res = await testRequest.post(`${queueRoute}/${printer.id}/submit/${first.id}`).send({});
    expect(res.status).toBe(200);

    await waitFor(async () => (await notificationService.list()).totalCount > 0);
    expect(printerApi.startPrint).toHaveBeenCalledWith("slow.gcode");
    const stored = await printJobService.printJobRepository.findOneBy({ id: first.id });
    expect(stored?.queuePosition).toBeNull();
    expect(stored?.status).not.toBe("FAILED");
    expect((await printJobService.printJobRepository.findOneBy({ id: second.id }))?.queuePosition).toBe(0);
    expect((await notificationService.list()).items[0]).toMatchObject({
      level: "warning",
      code: "submitRecovered",
      params: { fileName: "slow.gcode", startedByServer: true },
    });
  });

  it("tracks the upload of a queued job so its progress can be shown", async () => {
    const printer = await createTestPrinter(testRequest);
    const [job] = await queuedJob(printer.id, "tracked.gcode");
    vi.spyOn(printQueueService, "getPrinterNotReadyReason").mockResolvedValue(null);

    await testRequest.post(`${queueRoute}/${printer.id}/submit/${job.id}`).send({});

    await waitFor(async () => printerApi.uploadFile.mock.calls.length > 0);
    const { uploadToken } = printerApi.uploadFile.mock.calls[0][0];
    expect(uploadToken).toBeTruthy();
    const tracker = (printQueueService as any).fileUploadTrackerCache.getUpload(uploadToken);
    expect(tracker).toMatchObject({ printerId: printer.id, multerFile: { originalname: "tracked.gcode" } });
  });

  it("does not start it again when the printer already prints the timed out upload", async () => {
    const printer = await createTestPrinter(testRequest);
    const [job] = await queuedJob(printer.id, "started.gcode");
    vi.spyOn(printQueueService, "getPrinterNotReadyReason").mockResolvedValue(null);
    // The printer received the file and started it, but answered too late
    printerApi.uploadFile.mockImplementation(async () => {
      await printerEventsCache.setEvent(printer.id, "current", {
        state: { text: "Printing", flags: { operational: true, printing: true } },
        job: { file: { name: "started.gcode", path: "started.gcode" } },
      } as any);
      throw timeoutError();
    });

    await testRequest.post(`${queueRoute}/${printer.id}/submit/${job.id}`).send({});

    await waitFor(async () => (await notificationService.list()).totalCount > 0);
    expect(printerApi.startPrint).not.toHaveBeenCalled();
    expect((await notificationService.list()).items[0]).toMatchObject({
      code: "submitRecovered",
      params: { startedByServer: false },
    });
  });

  it("does not start a partial upload", async () => {
    const printer = await createTestPrinter(testRequest);
    const [job] = await queuedJob(printer.id, "partial.gcode");
    vi.spyOn(printQueueService, "getPrinterNotReadyReason").mockResolvedValue(null);
    printerApi.uploadFile.mockRejectedValue(timeoutError());
    printerApi.getFile.mockResolvedValue({ path: "partial.gcode", size: 40, date: null, dir: false });

    await testRequest.post(`${queueRoute}/${printer.id}/submit/${job.id}`).send({});

    await waitFor(async () => (await notificationService.list()).totalCount > 0);
    expect(printerApi.startPrint).not.toHaveBeenCalled();
    expect((await notificationService.list()).items[0]).toMatchObject({ code: "submitFailed" });
  });

  it("lists, marks read and deletes notifications", async () => {
    await notificationService.create({ level: "info", code: "test", message: "one" });
    const created = await notificationService.create({ level: "error", code: "test", message: "two" });

    let res = await testRequest.get(notificationsRoute);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ unreadCount: 2, totalCount: 2 });
    expect(res.body.items[0].message).toBe("two");

    res = await testRequest.post(`${notificationsRoute}/read-all`);
    expect(res.status).toBe(200);
    expect((await notificationService.list()).unreadCount).toBe(0);

    res = await testRequest.delete(`${notificationsRoute}/${created!.id}`);
    expect(res.status).toBe(200);
    expect((await notificationService.list()).totalCount).toBe(1);

    res = await testRequest.delete(notificationsRoute);
    expect(res.status).toBe(200);
    expect((await notificationService.list()).totalCount).toBe(0);
  });

  it("keeps only the newest notifications", async () => {
    const max = NotificationService.maxCount;
    (NotificationService as any).maxCount = 3;
    try {
      for (let i = 0; i < 5; i++) {
        await notificationService.create({ level: "info", code: "test", message: `n${i}` });
      }
      const list = await notificationService.list();
      expect(list.items.map((n) => n.message)).toEqual(["n4", "n3", "n2"]);
    } finally {
      (NotificationService as any).maxCount = max;
    }
  });
});

describe("submissionErrorReason", () => {
  it("explains timeouts and printer answers", () => {
    expect(
      submissionErrorReason(Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" })),
    ).toBe("Upload timed out");
    expect(
      submissionErrorReason(
        Object.assign(new Error("Request failed with status code 409"), {
          response: { status: 409, data: { error: "Printer is not operational" } },
        }),
      ),
    ).toBe("Request failed with status code 409 - HTTP 409 - Printer is not operational");
    expect(submissionErrorReason("weird")).toBe("Unknown error");
  });
});
