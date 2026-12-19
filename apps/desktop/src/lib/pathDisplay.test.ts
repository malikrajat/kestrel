import { describe, expect, it } from "vitest";
import { firstDroppedPath, isPathInside, pathToFileUri, splitPathSegments } from "./pathDisplay";

describe("pathDisplay", () => {
  it("splits Windows drive paths into cumulative breadcrumb segments", () => {
    const segments = splitPathSegments("C:\\Users\\Rajat\\Documents", "windows");
    expect(segments.map((s) => s.label)).toEqual(["C:", "Users", "Rajat", "Documents"]);
    expect(segments[0]).toMatchObject({ path: "C:\\", parentPath: null, isRoot: true });
    expect(segments[1]).toMatchObject({ path: "C:\\Users", parentPath: "C:\\" });
    expect(segments[3]).toMatchObject({
      path: "C:\\Users\\Rajat\\Documents",
      parentPath: "C:\\Users\\Rajat",
    });
  });

  it("splits Windows UNC paths", () => {
    const segments = splitPathSegments("\\\\server\\share\\folder\\sub", "windows");
    expect(segments.map((s) => s.label)).toEqual(["\\\\server\\share", "folder", "sub"]);
    expect(segments[0]?.parentPath).toBeNull();
    expect(segments[1]?.parentPath).toBe("\\\\server\\share");
  });

  it("splits POSIX paths with a root segment", () => {
    const segments = splitPathSegments("/home/rajat/Documents", "linux");
    expect(segments.map((s) => s.label)).toEqual(["/", "home", "rajat", "Documents"]);
    expect(segments[0]).toMatchObject({ path: "/", parentPath: null, isRoot: true });
    expect(segments[1]).toMatchObject({ path: "/home", parentPath: "/" });
    expect(segments[3]?.path).toBe("/home/rajat/Documents");
    expect(splitPathSegments("/", "linux")).toHaveLength(1);
  });

  it("extracts the first dropped path from uri-list or plain text", () => {
    expect(
      firstDroppedPath("# comment\nfile:///C:/Users/Rajat/My%20Docs\r\nfile:///C:/Other"),
    ).toBe("file:///C:/Users/Rajat/My%20Docs");
    expect(firstDroppedPath("", "  /home/rajat/Documents\n/tmp ")).toBe("/home/rajat/Documents");
    expect(firstDroppedPath("", "   ")).toBeNull();
  });

  it("builds file URIs and checks path containment", () => {
    expect(pathToFileUri("C:\\Users\\Rajat\\My Docs", "windows")).toBe(
      "file:///C:/Users/Rajat/My%20Docs",
    );
    expect(pathToFileUri("/home/rajat/My Docs", "linux")).toBe("file:///home/rajat/My%20Docs");
    expect(isPathInside("C:\\Users\\Rajat\\Documents", "C:\\Users\\Rajat", "windows")).toBe(true);
    expect(isPathInside("C:\\Users\\Rajatz", "C:\\Users\\Rajat", "windows")).toBe(false);
    expect(isPathInside("/home/rajat/Documents", "/home/rajat", "linux")).toBe(true);
    expect(isPathInside("/home/rajat2", "/home/rajat", "linux")).toBe(false);
  });
});
