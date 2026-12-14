import { AxiosError } from "axios";
import {
  MAX_QUERY_FAILURES_BEFORE_NO_RESPONSE,
  MoonrakerWebsocketAdapter,
  REOPEN_DELAY_MS,
  SILENT_SOCKET_MS,
} from "@/services/moonraker/moonraker-websocket.adapter";
import { API_STATE } from "@/shared/dtos/api-state.type";
import { SOCKET_STATE } from "@/shared/dtos/socket-state.type";

describe("MoonrakerWebsocketAdapter reconnection", () => {
  const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  const moonrakerClient = { getApiVersion: vi.fn(), getPrinterObjectsQuery: vi.fn() };
  const eventEmitter2 = { emit: vi.fn(), emitAsync: vi.fn() };
  const configService = { get: vi.fn().mockReturnValue("false") };

  const createAdapter = () => {
    const adapter = new MoonrakerWebsocketAdapter(
      (() => logger) as any,
      moonrakerClient as any,
      eventEmitter2 as any,
      configService as any,
      "test",
    );
    adapter.printerId = 1;
    vi.spyOn(adapter as any, "emitCurrentEvent").mockResolvedValue(undefined);
    return adapter;
  };
  const timeout = () => Object.assign(new AxiosError("timeout of 10000ms exceeded"), { isAxiosError: true });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("reopens a connection closed by the printer after a short wait", () => {
    const adapter = createAdapter();
    adapter.socketState = SOCKET_STATE.closed;
    (adapter as any).lastSetupAttempt = Date.now();

    expect(adapter.needsReopen()).toBe(false);
    vi.advanceTimersByTime(REOPEN_DELAY_MS);
    expect(adapter.needsReopen()).toBe(true);
  });

  it("does not reopen a connection the server closed on purpose", () => {
    const adapter = createAdapter();
    adapter.close();
    adapter.socketState = SOCKET_STATE.closed;
    vi.advanceTimersByTime(REOPEN_DELAY_MS);

    expect(adapter.needsReopen()).toBe(false);
  });

  it("retries a connection that could not be set up", async () => {
    const adapter = createAdapter();
    moonrakerClient.getApiVersion.mockRejectedValue(timeout());

    await expect(adapter.setupSocketSession()).rejects.toBeTruthy();
    expect(adapter.socketState).toBe(SOCKET_STATE.aborted);
    expect(adapter.needsReopen()).toBe(false);

    vi.advanceTimersByTime(REOPEN_DELAY_MS);
    expect(adapter.needsReopen()).toBe(true);
  });

  it("keeps a responding printer responding while reconnecting fails a few times", async () => {
    const adapter = createAdapter();
    adapter.apiState = API_STATE.responding;
    moonrakerClient.getApiVersion.mockRejectedValue(timeout());

    for (let i = 1; i < MAX_QUERY_FAILURES_BEFORE_NO_RESPONSE; i++) {
      await expect(adapter.setupSocketSession()).rejects.toBeTruthy();
      expect(adapter.apiState).toBe(API_STATE.responding);
    }
    await expect(adapter.setupSocketSession()).rejects.toBeTruthy();
    expect(adapter.apiState).toBe(API_STATE.noResponse);
  });

  it("reports a printer that never answered as not responding at once", async () => {
    const adapter = createAdapter();
    moonrakerClient.getApiVersion.mockRejectedValue(timeout());

    await expect(adapter.setupSocketSession()).rejects.toBeTruthy();
    expect(adapter.apiState).toBe(API_STATE.noResponse);
  });

  it("drops a connection that sends nothing for a long time", () => {
    const adapter = createAdapter();
    const terminate = vi.fn();
    adapter.socket = { terminate } as any;
    adapter.socketState = SOCKET_STATE.authenticated;
    adapter.lastMessageReceivedTimestamp = Date.now();

    (adapter as any).dropSilentSocket(Date.now() + SILENT_SOCKET_MS - 1000);
    expect(terminate).not.toHaveBeenCalled();

    (adapter as any).dropSilentSocket(Date.now() + SILENT_SOCKET_MS + 1000);
    expect(terminate).toHaveBeenCalled();
  });
});
