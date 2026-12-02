const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// This checkout ships the webpack bundle without its original TypeScript sources,
// so the modules under test are sliced out of the bundle and run in an isolated context.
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

function loadSolutionFinder(settingsOverrides = {}) {
    const settings = {
        getOpenSolutionsInSettings: () => false,
        getDotnetDefaultSolution: () => undefined,
        getOpenSolutionsInRootFolder: () => true,
        getOpenSolutionsInAltFolders: () => false,
        getAlternativeSolutionFolders: () => [],
        getOpenSolutionsInFoldersAndSubfolders: () => false,
        ...settingsOverrides
    };
    const fileSystem = {
        exists: async () => true,
        isDirectory: async () => false,
        readdir: async () => []
    };
    const found = ["C:/ws/A.sln", "C:/ws/B.sln"];
    const search = {
        searchFilesInDir: async (folder, extensions) =>
            found.filter(file => path.posix.dirname(file) === folder && extensions.some(extension => file.endsWith(extension)))
    };
    const exports = loadModule("t.SolutionFinder=void 0;", "t.SolutionFinder=c", {
        1936: path.posix,
        3820: fileSystem,
        5205: settings,
        1489: search,
        6716: {}
    });
    return { SolutionFinder: exports.SolutionFinder, settings };
}

function cacheSignature(roots) {
    return JSON.stringify({
        roots,
        settings: false,
        defaultSolution: undefined,
        root: true,
        alternatives: false,
        alternativeFolders: [],
        recursive: false
    });
}

test("a stale discovery cache does not hide solutions added to the workspace", async () => {
    const { SolutionFinder } = loadSolutionFinder();
    const roots = ["C:/ws"];
    const finder = Object.create(SolutionFinder.prototype);
    finder.workspaceRoots = roots;
    finder.openCommandSolutionPath = undefined;
    finder.workspaceState = {
        get: key =>
            key === "solutionExplorer.lastDiscoveredSolutions.v1"
                ? { signature: cacheSignature(roots), solutions: [{ root: "C:/ws", sln: "C:/ws/A.sln" }] }
                : undefined,
        update: async () => {}
    };

    const solutions = Array.from(await finder.findSolutions(), solution => ({ root: solution.root, sln: solution.sln }));

    assert.deepEqual(solutions, [
        { root: "C:/ws", sln: "C:/ws/A.sln" },
        { root: "C:/ws", sln: "C:/ws/B.sln" }
    ]);
});

test("discovery returns every solution found in the workspace", async () => {
    const { SolutionFinder } = loadSolutionFinder();
    const finder = Object.create(SolutionFinder.prototype);
    finder.workspaceRoots = ["C:/ws"];
    finder.openCommandSolutionPath = undefined;
    finder.workspaceState = { get: () => undefined, update: async () => {} };

    const solutions = Array.from(await finder.findSolutions(), solution => solution.sln);

    assert.deepEqual(solutions, ["C:/ws/A.sln", "C:/ws/B.sln"]);
});

function loadProvider() {
    return loadModule("t.SolutionExplorerProvider=void 0;", "t.SolutionExplorerProvider=c", {
        1398: { Disposable: class {}, EventEmitter: class {} },
        5205: { getShowMode: () => "activityBar", getTrackActiveItem: () => false },
        1073: {},
        5385: { normalizePath: value => value },
        6716: { EventTypes: { solution: "solution", file: "file" } }
    });
}

function createProvider(solutions, failOn) {
    const { SolutionExplorerProvider } = loadProvider();
    const provider = Object.create(SolutionExplorerProvider.prototype);
    const attempted = [];
    const loaded = [];
    provider.solutionFinder = {
        findSolutions: async () => solutions.map(name => ({ root: "C:/ws", sln: `C:/ws/${name}.sln` }))
    };
    provider.solutionTreeItemCollection = {
        children: [],
        get items() {
            return this.children;
        },
        get hasChildren() {
            return true;
        },
        reset() {
            this.children = [];
        },
        async addSolution(sln) {
            attempted.push(sln);
            if (sln === failOn)
                throw new Error("cannot load " + sln);
            const item = { path: sln };
            this.children.push(item);
            loaded.push(item);
        }
    };
    provider.templateEngineCollection = { reset() {}, createTemplateEngine() {} };
    provider.logger = { log() {} };
    provider.creatingSolutionItems = false;
    provider.refreshPending = false;
    return { provider, attempted, loaded };
}

test("every discovered solution is loaded into the tree", async () => {
    const { provider, attempted, loaded } = createProvider(["A", "B", "C"]);

    const items = await provider.createSolutionItems();

    assert.deepEqual(attempted, ["C:/ws/A.sln", "C:/ws/B.sln", "C:/ws/C.sln"]);
    assert.deepEqual(items, loaded);
    assert.equal(items.length, 3);
});

// Solutions in this checkout live in subfolders (Client/, Server/, Shared/), which the
// root-folder scan never reaches, so every one of them has to be found by the recursive
// scan. That scan must also stay out of generated folders such as Unity's Library or .vs.

function createFakeFileSystem(files) {
    const fileSet = new Set(files);
    const directories = new Set();
    for (const file of files) {
        let directory = path.posix.dirname(file);
        while (directory !== "." && directory !== "/" && !directory.endsWith(":/") && !directories.has(directory)) {
            directories.add(directory);
            directory = path.posix.dirname(directory);
        }
    }
    return {
        exists: async item => fileSet.has(item) || directories.has(item),
        isDirectory: async item => directories.has(item),
        readdir: async directory => {
            const names = new Set();
            for (const item of [...fileSet, ...directories])
                if (path.posix.dirname(item) === directory)
                    names.add(path.posix.basename(item));
            return [...names].sort();
        }
    };
}

function loadFileSearch(fileSystem) {
    const exports = loadModule("t.searchFilesInDir=void 0;", "return i}", {
        1936: path.posix,
        3820: fileSystem,
        319: {}
    });
    return exports.searchFilesInDir;
}

function loadFinderWithFileSystem(fileSystem, settingsOverrides = {}) {
    return loadModule("t.SolutionFinder=void 0;", "t.SolutionFinder=c", {
        1936: path.posix,
        3820: fileSystem,
        5205: {
            getOpenSolutionsInSettings: () => false,
            getDotnetDefaultSolution: () => undefined,
            getOpenSolutionsInRootFolder: () => true,
            getOpenSolutionsInAltFolders: () => false,
            getAlternativeSolutionFolders: () => [],
            getOpenSolutionsInFoldersAndSubfolders: () => false,
                ...settingsOverrides
        },
        1489: { searchFilesInDir: loadFileSearch(fileSystem) },
        6716: {}
    }).SolutionFinder;
}

test("recursive search looks into subfolders", async () => {
    const fileSystem = createFakeFileSystem([
        "C:/ws/A.slnx",
        "C:/ws/Server/Server.slnx",
        "C:/ws/Shared/Quantum/Quantum.slnx"
    ]);
    const searchFilesInDir = loadFileSearch(fileSystem);

    const found = Array.from(await searchFilesInDir("C:/ws", [".sln", ".slnx"], true));

    assert.deepEqual(found.sort(), ["C:/ws/A.slnx", "C:/ws/Server/Server.slnx", "C:/ws/Shared/Quantum/Quantum.slnx"]);
});

test("recursive search skips generated folders", async () => {
    const fileSystem = createFakeFileSystem([
        "C:/ws/A.slnx",
        "C:/ws/Library/Old.slnx",
        "C:/ws/Temp/Temp.slnx",
        "C:/ws/obj/Debug/Old.slnx",
        "C:/ws/bin/Copy.slnx",
        "C:/ws/node_modules/Dep/Dep.slnx",
        "C:/ws/.git/Backup.slnx",
        "C:/ws/.vs/U3DProject.slnx",
        "C:/ws/src/B.slnx"
    ]);
    const visited = [];
    const readdir = fileSystem.readdir;
    fileSystem.readdir = async directory => {
        visited.push(directory);
        return readdir(directory);
    };
    const searchFilesInDir = loadFileSearch(fileSystem);

    const found = Array.from(await searchFilesInDir("C:/ws", [".sln", ".slnx"], true));

    assert.deepEqual(found.sort(), ["C:/ws/A.slnx", "C:/ws/src/B.slnx"]);
    for (const skipped of ["C:/ws/Library", "C:/ws/Temp", "C:/ws/obj", "C:/ws/bin", "C:/ws/node_modules", "C:/ws/.git", "C:/ws/.vs"])
        assert.ok(!visited.includes(skipped), `${skipped} must not be searched`);
});

// "vssolution.altSolutionFolders" maps each folder to search to whether its subfolders are
// searched too. The older list form, which only searches the listed folders, still works.

const P07 = [
    "C:/ws/Root.slnx",
    "C:/ws/Client/U3DProject/U3DProject.slnx",
    "C:/ws/Client/U3DProject/Packages/Nested.slnx",
    "C:/ws/Server/Server.slnx",
    "C:/ws/Shared/Quantum/Quantum.slnx",
    "C:/ws/Shared/Wish/Wish.slnx",
    "C:/ws/Tools/Deep/Tool.slnx"
];

async function findWith(files, settings) {
    const SolutionFinder = loadFinderWithFileSystem(createFakeFileSystem(files), {
        getOpenSolutionsInRootFolder: () => false,
        getOpenSolutionsInAltFolders: () => true,
        ...settings
    });
    const finder = Object.create(SolutionFinder.prototype);
    finder.workspaceRoots = ["C:/ws"];
    finder.openCommandSolutionPath = undefined;
    return Array.from(await finder.findSolutions(), solution => solution.sln).sort();
}

test("each alternative folder has its own subfolder switch", async () => {
    const found = await findWith(P07, {
        getAlternativeSolutionFolders: () => ({ "Client/U3DProject": false, "Server": false, "Shared": true })
    });

    assert.deepEqual(found, [
        "C:/ws/Client/U3DProject/U3DProject.slnx",
        "C:/ws/Server/Server.slnx",
        "C:/ws/Shared/Quantum/Quantum.slnx",
        "C:/ws/Shared/Wish/Wish.slnx"
    ]);
});

test("an alternative folder without subfolders only searches that folder", async () => {
    assert.deepEqual(await findWith(P07, { getAlternativeSolutionFolders: () => ({ "Shared": false }) }), []);
});

test("the list form of alternative folders still searches only the listed folders", async () => {
    assert.deepEqual(
        await findWith(P07, { getAlternativeSolutionFolders: () => ["Server", "Shared"] }),
        ["C:/ws/Server/Server.slnx"]
    );
});

test("alternative folders are not searched when inAltFolders is off", async () => {
    assert.deepEqual(
        await findWith(P07, { getOpenSolutionsInAltFolders: () => false, getAlternativeSolutionFolders: () => ({ "Shared": true }) }),
        []
    );
});

test("the manifest declares alternative folders as folder switches, with no extra setting", () => {
    const properties = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8")).contributes.configuration.properties;

    assert.equal(properties["vssolution.solutionFolders"], undefined);
    assert.equal(properties["vssolution.openSolutions.inFoldersAndSubfolders"].default, false);
    const folders = properties["vssolution.altSolutionFolders"];
    assert.equal(folders.type, "object");
    assert.deepEqual(folders.additionalProperties, { type: "boolean" });
    assert.deepEqual(folders.default, { src: false });
});

test("a solution that fails to load does not hide the other solutions", async () => {
    const { provider, attempted, loaded } = createProvider(["A", "B", "C"], "C:/ws/B.sln");

    const items = await provider.createSolutionItems();

    assert.deepEqual(attempted, ["C:/ws/A.sln", "C:/ws/B.sln", "C:/ws/C.sln"]);
    assert.deepEqual(items, loaded);
    assert.deepEqual(
        items.map(item => item.path),
        ["C:/ws/A.sln", "C:/ws/C.sln"]
    );
});
