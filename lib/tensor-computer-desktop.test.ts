import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { desktopFolders, desktopScript, folderName } from "./tensor-computer-desktop";

describe("the desktop's project folders", () => {
  it("names a folder for its project, safely", () => {
    expect(folderName("  Photography   Portfolio ")).toBe("Photography Portfolio");
    expect(folderName("a/b\\c\nd")).toBe("a b c d");
    expect(folderName("..secret")).toBe("secret");
    expect(folderName("Pictures")).toBe("Pictures (project)");
    expect(folderName("")).toBe("");
  });

  it("gives each project one folder, two of a name apart", () => {
    expect(desktopFolders([{ project_name: "Site" }, { project_name: "Site" }, { project_name: null }, { project_name: "Nigeria" }])).toEqual(["Site", "Site 2", "Nigeria"]);
  });

  it("makes the folders, and removes only its own, only when empty", () => {
    const root = mkdtempSync(join(tmpdir(), "desk-"));
    const at = (script: string) => execFileSync("sh", ["-c", script.replaceAll("/data/desktop", root)]);
    at(desktopScript(["Nigeria", "It's \"quoted\" $HOME", "Old", "Kept"]));
    execFileSync("mkdir", [join(root, "Documents")]);
    writeFileSync(join(root, "Kept", "notes.txt"), "x");
    at(desktopScript(["Nigeria", "It's \"quoted\" $HOME"]));
    expect(readdirSync(root).filter((name) => !name.startsWith(".")).sort()).toEqual(["Documents", "It's \"quoted\" $HOME", "Kept", "Nigeria"]);
    expect(existsSync(join(root, ".projects", "Old"))).toBe(false);
  });
});
