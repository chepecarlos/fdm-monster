import {
  getSpoolmanToolFilaments,
  readSpoolmanPluginTools,
  spoolToLoadedFilament,
} from "@/services/octoprint/spoolman-tools.util";

const settings = {
  plugins: {
    Spoolman: {
      spoolmanUrl: "http://spoolman:7912/",
      selectedSpoolIds: {
        "1": { spoolId: "158" },
        "0": { spoolId: null },
        "2": { spoolId: "181" },
      },
    },
  },
};

describe("OctoPrint-Spoolman tools", () => {
  it("reads the spool selected for every tool", () => {
    expect(readSpoolmanPluginTools(settings)).toEqual({
      spoolmanUrl: "http://spoolman:7912",
      tools: [
        { tool: 0, spoolId: null },
        { tool: 1, spoolId: 158 },
        { tool: 2, spoolId: 181 },
      ],
    });
  });

  it("is null without the plugin", () => {
    expect(readSpoolmanPluginTools({ plugins: {} })).toBeNull();
    expect(readSpoolmanPluginTools({ plugins: { Spoolman: { selectedSpoolIds: {} } } })).toBeNull();
  });

  it("maps a Spoolman spool to the loaded filament of a tool", () => {
    expect(
      spoolToLoadedFilament(1, 158, {
        id: 158,
        remaining_weight: 13.27,
        filament: { name: "Negro", material: "PLA", color_hex: "000000", vendor: { name: "Sunlu" } },
      }),
    ).toEqual({
      head: 1,
      loaded: true,
      type: "PLA",
      color: "#000000",
      vendor: "Sunlu",
      spoolId: 158,
      name: "Negro",
      remainingGrams: 13.3,
    });
  });

  it("keeps tools whose spool cannot be read", async () => {
    const fetchSpool = vi.fn().mockImplementation(async (_url: string, id: number) => {
      if (id === 181) throw new Error("timeout");
      return { id, remaining_weight: 500, filament: { material: "PETG", color_hex: "FF0000" } };
    });

    const loaded = await getSpoolmanToolFilaments(settings, fetchSpool);

    expect(fetchSpool).toHaveBeenCalledWith("http://spoolman:7912", 158);
    expect(loaded?.map((t) => [t.head, t.loaded, t.type, t.color])).toEqual([
      [0, false, null, null],
      [1, true, "PETG", "#FF0000"],
      [2, true, null, null],
    ]);
  });
});
