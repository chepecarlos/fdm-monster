import axios from "axios";
import type { LoadedFilament } from "@/services/moonraker/snapmaker-u1.util";
import { normalizeHexColor } from "@/utils/parsers/filament-slots.util";

/**
 * OctoPrint-Spoolman plugin (https://github.com/mdziekon/octoprint-spoolman): the spool selected for every
 * tool is stored in the plugin settings as `selectedSpoolIds: { "0": { spoolId: "12" }, ... }`, next to the
 * Spoolman URL. Reading both lets the queue show which filament is loaded in every tool (e.g. a Prusa MMU3)
 * and how much is left, before a job is sent.
 */
export interface SpoolmanPluginTools {
  spoolmanUrl: string;
  tools: Array<{ tool: number; spoolId: number | null }>;
}

export interface SpoolmanSpool {
  id: number;
  remaining_weight?: number | null;
  filament?: {
    name?: string | null;
    material?: string | null;
    color_hex?: string | null;
    multi_color_hexes?: string | null;
    vendor?: { name?: string | null } | null;
  } | null;
}

export type SpoolFetcher = (spoolmanUrl: string, spoolId: number) => Promise<SpoolmanSpool>;

export function readSpoolmanPluginTools(settings: any): SpoolmanPluginTools | null {
  const plugin = settings?.plugins?.Spoolman;
  const spoolmanUrl = typeof plugin?.spoolmanUrl === "string" ? plugin.spoolmanUrl.trim() : "";
  const selected = plugin?.selectedSpoolIds;
  if (!spoolmanUrl || !selected || typeof selected !== "object") {
    return null;
  }

  const tools = Object.entries(selected)
    .map(([tool, value]: [string, any]) => {
      const spoolId = Number.parseInt(value?.spoolId, 10);
      return { tool: Number.parseInt(tool, 10), spoolId: Number.isFinite(spoolId) ? spoolId : null };
    })
    .filter((entry) => Number.isInteger(entry.tool) && entry.tool >= 0)
    .sort((a, b) => a.tool - b.tool);

  return tools.length ? { spoolmanUrl: spoolmanUrl.replace(/\/+$/, ""), tools } : null;
}

export function spoolToLoadedFilament(
  tool: number,
  spoolId: number | null,
  spool: SpoolmanSpool | null,
): LoadedFilament {
  const filament = spool?.filament;
  const firstColor = filament?.color_hex ?? filament?.multi_color_hexes?.split(",")[0] ?? null;
  const remaining = spool?.remaining_weight;
  return {
    head: tool,
    loaded: spoolId !== null,
    type: filament?.material ?? null,
    color: firstColor ? normalizeHexColor(firstColor.startsWith("#") ? firstColor : `#${firstColor}`) : null,
    vendor: filament?.vendor?.name ?? null,
    spoolId,
    name: filament?.name ?? null,
    remainingGrams: typeof remaining === "number" ? Math.round(remaining * 10) / 10 : null,
  };
}

export const fetchSpoolmanSpool: SpoolFetcher = async (spoolmanUrl, spoolId) => {
  const response = await axios.get<SpoolmanSpool>(`${spoolmanUrl}/api/v1/spool/${spoolId}`, { timeout: 5000 });
  return response.data;
};

/**
 * Loaded filament per tool from the OctoPrint settings, or null when the Spoolman plugin is not configured.
 * A spool that cannot be read from Spoolman is still listed (selected, but without color/type/weight).
 */
export async function getSpoolmanToolFilaments(
  settings: any,
  fetchSpool: SpoolFetcher = fetchSpoolmanSpool,
): Promise<LoadedFilament[] | null> {
  const plugin = readSpoolmanPluginTools(settings);
  if (!plugin) {
    return null;
  }

  return Promise.all(
    plugin.tools.map(async ({ tool, spoolId }) => {
      if (spoolId === null) return spoolToLoadedFilament(tool, null, null);
      const spool = await fetchSpool(plugin.spoolmanUrl, spoolId).catch(() => null);
      return spoolToLoadedFilament(tool, spoolId, spool);
    }),
  );
}
