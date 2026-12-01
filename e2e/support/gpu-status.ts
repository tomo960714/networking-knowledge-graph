/**
 * Pure classification of Chromium's DevTools `SystemInfo.getInfo` result
 * (unit-tested in tests/server/gpu-status.test.ts). Used by the offline smoke
 * GPU check; it never touches the GPU itself.
 *
 * Evidence used, strongest first:
 * - `gpu.featureStatus`: Chromium's own per-feature verdict, the same data as
 *   chrome://gpu "Graphics Feature Status". Values starting with "enabled"
 *   mean hardware acceleration; "disabled_*", "unavailable_*" and "software"
 *   mean it is not used. Unknown values are not guessed at.
 * - `gpu.auxAttributes.glRenderer` (if present): a renderer naming NVIDIA /
 *   GeForce / Quadro means the hardware driver is in use.
 * - `commandLine`: confirms `--disable-gpu` reached the browser.
 * `gpu.devices` only lists the GPUs on the PCI bus (a physical GPU may be
 * listed there); it says nothing about use and is reported for information only.
 *
 * Missing or unexpected information never counts as "software": the verdict
 * is then "inconclusive" and the test fails.
 */

export type GpuVerdict = {
  verdict: "software" | "hardware" | "inconclusive";
  reasons: string[];
  featureStatus: Record<string, string>;
  glRenderer: string | null;
  devices: string[];
};

/** Must be reported, or the result is inconclusive. */
export const REQUIRED_FEATURES = ["gpu_compositing", "rasterization", "webgl", "vulkan"] as const;
/** CPU-side settings that appear in featureStatus but are not GPU acceleration. */
const CPU_ONLY = new Set(["multiple_raster_threads"]);
const HARDWARE_RENDERER = /nvidia|geforce|quadro/i;

type Info = {
  gpu?: { featureStatus?: unknown; auxAttributes?: unknown; devices?: unknown };
  commandLine?: unknown;
};

const isStringRecord = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");

export function classifyGpuInfo(raw: unknown): GpuVerdict {
  const info = (typeof raw === "object" && raw !== null ? raw : {}) as Info;
  const hardware: string[] = [];
  const unknown: string[] = [];

  const featureStatus = isStringRecord(info.gpu?.featureStatus) ? info.gpu.featureStatus : {};
  if (Object.keys(featureStatus).length === 0) unknown.push("featureStatus missing or empty");
  for (const key of REQUIRED_FEATURES) if (!(key in featureStatus)) unknown.push(`featureStatus.${key} missing`);
  for (const [key, value] of Object.entries(featureStatus)) {
    if (CPU_ONLY.has(key)) continue;
    if (/^enabled/.test(value)) hardware.push(`${key}: ${value}`);
    else if (!/^(disabled|unavailable)/.test(value) && value !== "software") unknown.push(`${key}: unexpected value "${value}"`);
  }

  const aux = isStringRecord(info.gpu?.auxAttributes) ? info.gpu.auxAttributes : {};
  const glRenderer = typeof aux.glRenderer === "string" ? aux.glRenderer : null;
  if (glRenderer && HARDWARE_RENDERER.test(glRenderer)) hardware.push(`glRenderer: ${glRenderer}`);

  const commandLine = typeof info.commandLine === "string" ? info.commandLine : "";
  if (!/(^|\s)--disable-gpu(\s|$)/.test(commandLine)) unknown.push("--disable-gpu not found in the browser command line");

  const devices = Array.isArray(info.gpu?.devices)
    ? (info.gpu.devices as { vendorId?: number; deviceId?: number; deviceString?: string }[]).map(
        (d) => `0x${(d.vendorId ?? 0).toString(16)}:0x${(d.deviceId ?? 0).toString(16)}${d.deviceString ? ` ${d.deviceString}` : ""}`,
      )
    : [];

  const verdict = hardware.length > 0 ? "hardware" : unknown.length > 0 ? "inconclusive" : "software";
  return { verdict, reasons: [...hardware, ...unknown], featureStatus, glRenderer, devices };
}
