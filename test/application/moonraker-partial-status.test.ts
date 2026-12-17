import { mergeKlipperStatus, MoonrakerWebsocketAdapter } from "@/services/moonraker/moonraker-websocket.adapter";

// Full state from a printer object query, as a Snapmaker U1 reports it while printing
const fullStatus = () => ({
  webhooks: { state: "ready", state_message: "Printer is ready" },
  print_stats: { state: "printing", filename: "Microfono_PLA_1h7m.gcode", print_duration: 3000, total_duration: 3100 },
  display_status: { progress: 0.58, message: null },
  idle_timeout: { state: "Printing", printing_time: 3100 },
  pause_resume: { is_paused: false },
});

describe(mergeKlipperStatus.name, () => {
  it("keeps the fields a partial update does not carry", () => {
    const merged = mergeKlipperStatus(fullStatus(), {
      print_stats: { print_duration: 3050, total_duration: 3150 },
    });
    expect(merged.print_stats).toEqual({
      state: "printing",
      filename: "Microfono_PLA_1h7m.gcode",
      print_duration: 3050,
      total_duration: 3150,
    });
    expect(merged.webhooks.state).toBe("ready");
  });

  it("updates several objects at once and ignores unknown ones", () => {
    const merged = mergeKlipperStatus(fullStatus(), {
      display_status: { progress: 0.6 },
      idle_timeout: { printing_time: 3200 },
      unknown_object: { value: 1 },
    });
    expect(merged.display_status).toEqual({ progress: 0.6, message: null });
    expect(merged.idle_timeout).toEqual({ state: "Printing", printing_time: 3200 });
    expect("unknown_object" in merged).toBe(false);
  });
});

describe("MoonrakerWebsocketAdapter status updates", () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const createAdapter = () => {
    const adapter = new MoonrakerWebsocketAdapter(
      (() => logger) as any,
      {} as any,
      { emit: vi.fn() } as any,
      { get: vi.fn().mockReturnValue("false") } as any,
      "test",
    );
    adapter.printerId = 1;
    return adapter;
  };
  const statusUpdate = (data: any) => ({ method: "notify_status_update", params: [data, 123.4] });

  it("still reports the print after a partial print_stats update", async () => {
    const adapter = createAdapter();
    const emitted: any[] = [];
    vi.spyOn(adapter as any, "emitEvent").mockImplementation(async (name: any, payload: any) => {
      if (name === "current") emitted.push(payload);
    });
    (adapter as any).printerObjects = { eventtime: 1, status: fullStatus() };

    await (adapter as any).onEventMessage(statusUpdate({ print_stats: { print_duration: 3050 } }));

    const current = emitted.at(-1);
    expect(current.state.flags.printing).toBe(true);
    expect(current.job.file.name).toBe("Microfono_PLA_1h7m.gcode");
    expect(current.progress.printTime).toBe(3050);
  });

  it("waits for a full query when there is no state yet", async () => {
    const adapter = createAdapter();
    const emitCurrent = vi.spyOn(adapter as any, "emitCurrentEvent");
    (adapter as any).printerObjects = { eventtime: 1, status: null };

    await (adapter as any).onEventMessage(statusUpdate({ print_stats: { print_duration: 1 } }));

    expect(emitCurrent).not.toHaveBeenCalled();
  });

  it("sends the slicer estimate of the printing file, read once", async () => {
    const getServerFileMetadata = vi.fn().mockResolvedValue({ data: { result: { estimated_time: 3994 } } });
    const adapter = new MoonrakerWebsocketAdapter(
      (() => logger) as any,
      { getServerFileMetadata } as any,
      { emit: vi.fn() } as any,
      { get: vi.fn().mockReturnValue("false") } as any,
      "test",
    );
    adapter.printerId = 1;
    (adapter as any).login = { printerURL: "http://u1" };
    const emitted: any[] = [];
    vi.spyOn(adapter as any, "emitEvent").mockImplementation(async (name: any, payload: any) => {
      if (name === "current") emitted.push(payload);
    });
    (adapter as any).printerObjects = { eventtime: 1, status: fullStatus() };

    await (adapter as any).onEventMessage(statusUpdate({ print_stats: { print_duration: 700 } }));
    await vi.waitFor(() => expect(emitted.at(-1).job.estimatedPrintTime).toBe(3994));
    expect(emitted[0].job.estimatedPrintTime).toBeNull();

    await (adapter as any).onEventMessage(statusUpdate({ print_stats: { print_duration: 701 } }));
    expect(emitted.at(-1).job.estimatedPrintTime).toBe(3994);
    expect(getServerFileMetadata).toHaveBeenCalledTimes(1);
    expect(getServerFileMetadata).toHaveBeenCalledWith({ printerURL: "http://u1" }, "Microfono_PLA_1h7m.gcode");
  });
});
