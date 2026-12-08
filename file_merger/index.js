import { readdir, readFile, writeFile, unlink, rmdir } from "node:fs/promises";
import { join, extname } from "node:path";
import stripJsonComments from "strip-json-comments";

const start = Date.now();
let mergedFiles = 0;

async function entries(path) {
    return (await readdir(path, { withFileTypes: true }))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepMerge(target, source) {
    if (Array.isArray(target) && Array.isArray(source)) return [...target, ...source];
    if (!isObject(target) || !isObject(source)) return source;

    // Define own properties so JSON keys such as __proto__ remain ordinary data.
    for (const [key, value] of Object.entries(source)) {
        Object.defineProperty(target, key, {
            value: Object.hasOwn(target, key) ? deepMerge(target[key], value) : value,
            enumerable: true,
            writable: true,
            configurable: true
        });
    }
    return target;
}

async function readJson(path) {
    try {
        const text = await readFile(path, "utf8");
        return JSON.parse(stripJsonComments(text.replace(/^\uFEFF/, "")));
    } catch (error) {
        throw new Error(`Cannot read JSON file ${path}: ${error.message}`, { cause: error });
    }
}

async function collect(path, extension, files, folders) {
    for (const entry of await entries(path)) {
        const child = join(path, entry.name);
        if (entry.isDirectory()) await collect(child, extension, files, folders);
        else if (entry.isFile() && extname(entry.name) === extension) files.push(child);
    }
    folders.add(path);
}

async function mergeFolder(folder, targets) {
    const consumed = [];
    const folders = new Set();
    const outputs = [];
    for (const target of targets) {
        const extension = extname(target);
        const fragments = [];
        await collect(folder, extension, fragments, folders);
        if (!fragments.length) continue;

        let content;
        if (extension === ".json") {
            let data = await readJson(target);
            for (const fragment of fragments) data = deepMerge(data, await readJson(fragment));
            content = JSON.stringify(data, null, 4) + "\n";
        } else {
            content = await readFile(target, "utf8");
            for (const fragment of fragments) {
                const text = await readFile(fragment, "utf8");
                if (content && !content.endsWith("\n")) content += "\n";
                content += text;
            }
        }
        outputs.push({ target, content });
        consumed.push(...fragments);
    }

    // Read and validate every fragment before writing or removing anything.
    for (const { target, content } of outputs) await writeFile(target, content);
    for (const fragment of consumed) {
        await unlink(fragment);
        mergedFiles++;
    }
    // collect inserts children first; retain folders containing unrelated files.
    for (const path of folders) {
        if ((await readdir(path)).length === 0) await rmdir(path);
    }
}

async function search(path, optional = false) {
    let children;
    try {
        children = await entries(path);
    } catch (error) {
        if (optional && error.code === "ENOENT") return;
        throw error;
    }
    const files = new Set(children.filter(entry => entry.isFile()).map(entry => entry.name));
    for (const entry of children) {
        if (!entry.isDirectory()) continue;
        const folder = join(path, entry.name);
        const targets = [".json", ".lang"]
            .map(extension => entry.name + extension)
            .filter(name => files.has(name))
            .map(name => join(path, name));
        if (targets.length) await mergeFolder(folder, targets);
        else await search(folder);
    }
}

await search("RP", true);
await search("BP", true);
console.info(`Merged ${mergedFiles} files in ${(Date.now() - start) / 1000} seconds`);
