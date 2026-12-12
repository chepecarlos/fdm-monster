import { normalizeSlicerUploadPath } from "@/services/virtual-directory.utils";

describe("normalizeSlicerUploadPath", () => {
  it("trims slashes and spaces around every folder", () => {
    expect(normalizeSlicerUploadPath("/CuadroPadre/ Soportes /")).toBe("CuadroPadre/Soportes");
    expect(normalizeSlicerUploadPath("Figuras\\Anime")).toBe("Figuras/Anime");
    expect(normalizeSlicerUploadPath("./Figuras//Anime")).toBe("Figuras/Anime");
  });

  it("returns the root for an empty, missing or not allowed path", () => {
    expect(normalizeSlicerUploadPath("")).toBe("");
    expect(normalizeSlicerUploadPath("/")).toBe("");
    expect(normalizeSlicerUploadPath(undefined)).toBe("");
    expect(normalizeSlicerUploadPath("../outside")).toBe("");
    expect(normalizeSlicerUploadPath("a/<b>")).toBe("");
  });
});
