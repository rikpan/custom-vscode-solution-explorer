const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// Project files are read as MSBuild globs. A .csproj that includes its sources with
// "../../Client/.../**/*.cs" must list them on Windows too, where the glob is written
// with forward slashes but the paths found on disk are separated by backslashes.
const bundle = fs.readFileSync(path.join(__dirname, "../out/extension.js"), "utf8");

function loadModule(startMarker, endMarker, dependencies) {
    const start = bundle.indexOf(startMarker);
    const end = bundle.indexOf(endMarker, start);
    assert.ok(start >= 0 && end > start, `${startMarker} must exist in the shipped bundle`);
    const exports = {};
    vm.runInNewContext(bundle.slice(start, end + endMarker.length), {
        t: exports,
        r: id => dependencies[id],
        console
    });
    return exports;
}

function loadGlobTest() {
    return loadModule("t.isGlobPattern=t.globFileSearch=t.globTest=void 0;", "t.globTest=s", {
        1936: path.win32,
        3820: {}
    }).globTest;
}

function loadInclude() {
    return loadModule("t.Include=void 0;", "t.Include=a", {
        1936: path.win32,
        3820: {},
        6153: {},
        4651: { IncludeBase: class {} }
    }).Include;
}

const SHARED_PROJECT_GLOB = "Client/U3DProject/Assets/WishProtocol/**/*.cs";

test("a glob with folders in it matches a Windows path", () => {
    const globTest = loadGlobTest();

    assert.equal(
        globTest(SHARED_PROJECT_GLOB, "D:\\Project\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\WishPayload.cs"),
        true
    );
});

test("a glob with folders in it still matches a path with forward slashes", () => {
    const globTest = loadGlobTest();

    assert.equal(globTest(SHARED_PROJECT_GLOB, "/home/me/P07/Client/U3DProject/Assets/WishProtocol/WishPayload.cs"), true);
});

test("a glob matches files nested below the folder it names", () => {
    const globTest = loadGlobTest();

    assert.equal(
        globTest(SHARED_PROJECT_GLOB, "D:\\Project\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\Modules\\HumanoidCapability.cs"),
        true
    );
});

test("a glob does not match files of another folder", () => {
    const globTest = loadGlobTest();

    assert.equal(globTest("Client/U3DProject/Assets/WishProtocol/**/*.cs", "D:\\Project\\P07\\Server\\Server.cs"), false);
});

test("a plain wildcard still matches everything with the extension", () => {
    const globTest = loadGlobTest();

    assert.equal(globTest("**/*.cs", "D:\\Project\\P07\\Server\\Server.cs"), true);
});

test("a glob ending in *.cs does not match the .cs.meta files Unity writes next to them", () => {
    const globTest = loadGlobTest();

    assert.equal(globTest(SHARED_PROJECT_GLOB, "D:\\Project\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\WishPayload.cs.meta"), false);
    assert.equal(globTest(SHARED_PROJECT_GLOB, "D:\\Project\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\Modules.meta"), false);
});

test("files included from outside the project are listed under LinkBase without a cut-off folder", async () => {
    const files = {
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol": "dir",
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\WishPayload.cs": "file",
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\WishPayload.cs.meta": "file",
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\Modules": "dir",
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\Modules.meta": "file",
        "D:\\P07\\Client\\U3DProject\\Assets\\WishProtocol\\Modules\\PositionCapability.cs": "file"
    };
    const fileSystem = {
        exists: async p => p in files,
        isDirectory: async p => files[p] === "dir",
        readdir: async p => Object.keys(files)
            .filter(f => path.win32.dirname(f) === p)
            .map(f => path.win32.basename(f))
    };
    const glob = loadModule("t.isGlobPattern=t.globFileSearch=t.globTest=void 0;", "t.isGlobPattern=i", {
        1936: path.win32,
        3820: fileSystem
    });
    const base = loadModule("t.IncludeBase=void 0;", "t.IncludeBase=s", {
        1936: path.win32,
        1324: { ProjectItem: class { constructor(type) { this.type = type; } } }
    });
    const Include = loadModule("t.Include=void 0;", "t.Include=a", {
        1936: path.win32,
        3820: fileSystem,
        6153: glob,
        4651: base
    }).Include;

    const include = new Include("Compile", "../../Client/U3DProject/Assets/WishProtocol/**/*.cs", undefined, "WishProtocol");
    const entries = Array.from(await include.getEntries("D:\\P07\\Shared\\Wish", []));
    const paths = entries.map(e => e.relativePath).sort();

    assert.deepEqual(paths, [
        "WishProtocol",
        "WishProtocol\\Modules",
        "WishProtocol\\Modules\\PositionCapability.cs",
        "WishProtocol\\WishPayload.cs"
    ]);
});

test("leading ../ segments are removed from an include, whichever separator is used", () => {
    const include = Object.create(loadInclude().prototype);

    assert.equal(include.cleanPathDownAtStart("../../Client/U3DProject/Assets/WishProtocol/**/*.cs"), "Client/U3DProject/Assets/WishProtocol/**/*.cs");
    assert.equal(include.cleanPathDownAtStart("..\\..\\Shared\\Wish\\**\\*.cs"), "Shared\\Wish\\**\\*.cs");
    assert.equal(include.cleanPathDownAtStart("WishProtocol/**/*.cs"), "WishProtocol/**/*.cs");
});
