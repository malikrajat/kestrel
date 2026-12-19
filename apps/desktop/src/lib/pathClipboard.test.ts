import { describe, expect, it } from "vitest";
import {
  formatCopyPaths,
  formatPathValue,
  quotePath,
  relativePath,
  toUnixStylePath,
} from "@/lib/pathClipboard";

describe("pathClipboard", () => {
  it("computes relative paths on Windows and POSIX", () => {
    expect(relativePath("C:\\work\\proj\\src\\main.ts", "C:\\work\\proj", "windows")).toBe(
      "src\\main.ts",
    );
    expect(relativePath("c:\\work\\proj\\src\\main.ts", "C:\\WORK\\proj", "windows")).toBe(
      "src\\main.ts",
    );
    expect(relativePath("C:\\work\\other.txt", "C:\\work\\proj", "windows")).toBe("..\\other.txt");
    expect(relativePath("D:\\work\\other.txt", "C:\\work\\proj", "windows")).toBeNull();
    expect(relativePath("\\\\server\\share\\a\\b.txt", "\\\\SERVER\\Share\\a", "windows")).toBe(
      "b.txt",
    );
    expect(relativePath("/home/rajat/proj/src/main.ts", "/home/rajat/proj", "linux")).toBe(
      "src/main.ts",
    );
    expect(relativePath("/home/rajat/proj", "/home/rajat/proj", "linux")).toBe(".");
    expect(relativePath("/etc/hosts", "/home/rajat", "linux")).toBe("../../etc/hosts");
  });

  it("formats path variants", () => {
    const options = { basePath: "C:\\work\\proj", platform: "windows" };
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "absolute", options)).toBe(
      "C:\\work\\proj\\a b.txt",
    );
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "relative", options)).toBe("a b.txt");
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "quoted", options)).toBe(
      '"C:\\work\\proj\\a b.txt"',
    );
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "unix", options)).toBe(
      "C:/work/proj/a b.txt",
    );
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "quotedUnix", options)).toBe(
      '"C:/work/proj/a b.txt"',
    );
    expect(formatPathValue("C:\\work\\proj\\a b.txt", "fileUrl", options)).toBe(
      "file:///C:/work/proj/a%20b.txt",
    );
    expect(formatPathValue("C:\\work\\proj\\a.txt", "parent", options)).toBe("C:\\work\\proj");
    expect(toUnixStylePath("C:\\a\\b")).toBe("C:/a/b");
    expect(quotePath('a"b')).toBe('"a\\"b"');
  });

  it("formats multi-selection and markdown links", () => {
    const entries = [
      { id: "/home/rajat/proj/src/a.ts", name: "a.ts" },
      { id: "/home/rajat/proj/README.md", name: "README.md" },
    ];
    const options = { basePath: "/home/rajat/proj", platform: "linux" };
    expect(formatCopyPaths(entries, "relative", options)).toBe("src/a.ts\nREADME.md");
    expect(formatCopyPaths(entries, "quotedUnix", options)).toBe(
      '"/home/rajat/proj/src/a.ts"\n"/home/rajat/proj/README.md"',
    );
    expect(formatCopyPaths(entries, "markdown", options)).toBe(
      "[a.ts](/home/rajat/proj/src/a.ts)\n[README.md](/home/rajat/proj/README.md)",
    );
    expect(formatCopyPaths([], "absolute", options)).toBeNull();
    expect(
      formatCopyPaths([{ id: "D:\\other\\x.txt", name: "x.txt" }], "relative", {
        basePath: "C:\\work",
        platform: "windows",
      }),
    ).toBeNull();
  });
});
