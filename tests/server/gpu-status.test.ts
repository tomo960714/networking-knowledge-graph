/** The offline smoke GPU check: only positive evidence of software rendering passes. */
import { describe, expect, it } from "vitest";
import { classifyGpuInfo } from "../../e2e/support/gpu-status";

const software = {
  "2d_canvas": "unavailable_software",
  gpu_compositing: "disabled_software",
  multiple_raster_threads: "enabled_on",
  opengl: "disabled_off",
  rasterization: "disabled_software",
  video_decode: "disabled_software",
  vulkan: "disabled_off",
  webgl: "unavailable_software",
  webgpu: "disabled_off",
};
const info = (featureStatus: unknown, extra: Record<string, unknown> = {}) => ({
  gpu: { devices: [{ vendorId: 0x10de, deviceId: 0x1b80, deviceString: "" }], featureStatus, auxAttributes: {}, ...extra },
  commandLine: "/x/chrome-headless-shell --headless --disable-gpu --no-sandbox",
});

describe("classifyGpuInfo", () => {
  it("passes only with software statuses, the flag in the command line, and ignores CPU-only settings", () => {
    const r = classifyGpuInfo(info(software));
    expect(r.verdict).toBe("software");
    expect(r.reasons).toEqual([]);
    expect(r.devices).toEqual(["0x10de:0x1b80"]); // listed GPU = present on the bus, not used
  });

  it("reports hardware for any GPU feature that is enabled", () => {
    for (const value of ["enabled", "enabled_readback", "enabled_force"]) {
      const r = classifyGpuInfo(info({ ...software, gpu_compositing: value }));
      expect(r.verdict).toBe("hardware");
      expect(r.reasons[0]).toContain("gpu_compositing");
    }
    expect(classifyGpuInfo(info({ ...software, vulkan: "enabled" })).verdict).toBe("hardware");
  });

  it("reports hardware for an NVIDIA renderer even when the statuses look like software", () => {
    const r = classifyGpuInfo(info(software, { auxAttributes: { glRenderer: "NVIDIA GeForce RTX 3060/PCIe/SSE2" } }));
    expect(r.verdict).toBe("hardware");
  });

  it("is inconclusive — never software — when information is missing or unexpected", () => {
    expect(classifyGpuInfo(undefined).verdict).toBe("inconclusive");
    expect(classifyGpuInfo({ gpu: { devices: [] }, commandLine: "--disable-gpu" }).verdict).toBe("inconclusive");
    expect(classifyGpuInfo(info({})).verdict).toBe("inconclusive");
    const noVulkan: Record<string, string> = { ...software };
    delete noVulkan.vulkan;
    expect(classifyGpuInfo(info(noVulkan)).reasons).toContain("featureStatus.vulkan missing");
    expect(classifyGpuInfo(info({ ...software, webgl: "something_new" })).verdict).toBe("inconclusive");
    expect(classifyGpuInfo({ ...info(software), commandLine: "" }).verdict).toBe("inconclusive");
    expect(classifyGpuInfo({ ...info(software), commandLine: "--disable-gpu-compositing" }).verdict).toBe("inconclusive");
  });
});
