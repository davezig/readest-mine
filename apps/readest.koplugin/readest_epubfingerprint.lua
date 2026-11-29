-- Fork: content fingerprint of an EPUB, for pairing copies over WebDAV.
--
-- MUST stay identical to computeContentFingerprint in
-- apps/readest-app/src/services/sync/file/pairing.ts: md5 of one line per
-- spine item, "<zip path>\t<uncompressed size>", joined by "\n", in reading
-- order. A ReadAloud EPUB3 and the same file with its audio removed keep
-- every chapter file byte for byte, so they get the same fingerprint, and
-- Readest and KOReader treat them as one book for progress.
--
-- The zip path is the manifest href resolved against the OPF's folder and
-- percent-decoded, as foliate-js does for a section's id. The sizes come
-- from the zip's central directory, read here directly (it is a small index
-- at the end of the file, so the book itself is never decompressed). The
-- OPF is read through crengine, which already has the book open.

local logger = require("logger")
local sha2 = require("ffi/sha2")

local Fingerprint = {}

local function u16(s, i)
    local a, b = s:byte(i, i + 1)
    return a + b * 256
end

local function u32(s, i)
    local a, b, c, d = s:byte(i, i + 3)
    return a + b * 256 + c * 65536 + d * 16777216
end

-- Uncompressed size of every entry, by its name in the zip. Returns nil when
-- the file isn't a zip this reader understands (e.g. ZIP64).
function Fingerprint.readZipSizes(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local ok, sizes = pcall(function()
        local file_size = f:seek("end")
        -- The end-of-central-directory record is 22 bytes plus a comment of
        -- up to 65535 bytes, so it is within the last 65557 bytes.
        local tail_len = math.min(file_size, 65557)
        f:seek("set", file_size - tail_len)
        local tail = f:read(tail_len)
        local eocd
        local from = 1
        while true do
            local found = tail:find("PK\5\6", from, true)
            if not found then break end
            eocd = found
            from = found + 1
        end
        if not eocd or eocd + 21 > #tail then return nil end
        local count = u16(tail, eocd + 10)
        local cd_size = u32(tail, eocd + 12)
        local cd_offset = u32(tail, eocd + 16)
        if count == 0xFFFF or cd_size == 0xFFFFFFFF or cd_offset == 0xFFFFFFFF then
            return nil -- ZIP64; EPUBs this large don't occur in practice
        end
        f:seek("set", cd_offset)
        local cd = f:read(cd_size)
        if not cd or #cd < cd_size then return nil end
        local result = {}
        local pos = 1
        for _ = 1, count do
            if cd:sub(pos, pos + 3) ~= "PK\1\2" then return nil end
            local size = u32(cd, pos + 24)
            local name_len = u16(cd, pos + 28)
            local extra_len = u16(cd, pos + 30)
            local comment_len = u16(cd, pos + 32)
            local name = cd:sub(pos + 46, pos + 45 + name_len)
            result[name] = size
            pos = pos + 46 + name_len + extra_len + comment_len
        end
        return result
    end)
    f:close()
    if not ok then
        logger.warn("ReadestSync: cannot read zip index", sizes)
        return nil
    end
    return sizes
end

local ENTITIES = { amp = "&", lt = "<", gt = ">", quot = '"', apos = "'" }

local function decodeEntities(s)
    return (s:gsub("&(#?x?)(%w+);", function(prefix, body)
        if prefix == "" then return ENTITIES[body] end
        local code = prefix == "#x" and tonumber(body, 16) or tonumber(body)
        if code and code < 128 then return string.char(code) end
    end))
end

local function attr(attrs, name)
    local value = attrs:match("%s" .. name .. "%s*=%s*\"([^\"]*)\"")
        or attrs:match("%s" .. name .. "%s*=%s*'([^']*)'")
    return value and decodeEntities(value)
end

local function percentDecode(s)
    return (s:gsub("%%(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end))
end

-- Resolve an href against the OPF's path the way a URL resolves: drop any
-- query or fragment, apply "." and "..", then percent-decode.
function Fingerprint.resolveHref(href, opf_path)
    href = href:gsub("[?#].*$", "")
    local base = href:sub(1, 1) == "/" and "" or (opf_path:match("^(.*/)") or "")
    local segments = {}
    for segment in (base .. href):gmatch("[^/]+") do
        if segment == ".." then
            segments[#segments] = nil
        elseif segment ~= "." then
            segments[#segments + 1] = segment
        end
    end
    return percentDecode(table.concat(segments, "/"))
end

-- The spine as resolved zip paths, in reading order, from the OPF text.
function Fingerprint.spinePaths(opf, opf_path)
    local hrefs = {}
    for attrs in opf:gmatch("<[%w_]*:?item(%s[^>]*)>") do
        local id, href = attr(attrs, "id"), attr(attrs, "href")
        if id and href then hrefs[id] = href end
    end
    local paths = {}
    for attrs in opf:gmatch("<[%w_]*:?itemref(%s[^>]*)>") do
        local href = hrefs[attr(attrs, "idref") or ""]
        -- foliate-js skips a spine item missing from the manifest too.
        if href then paths[#paths + 1] = Fingerprint.resolveHref(href, opf_path) end
    end
    return paths
end

-- The fingerprint from spine paths and zip sizes, or nil when any size is
-- unknown (the app returns undefined then, so neither side pairs).
function Fingerprint.compute(paths, sizes)
    if #paths == 0 then return nil end
    local lines = {}
    for i, path in ipairs(paths) do
        local size = sizes[path]
        if not size or size <= 0 then return nil end
        lines[i] = path .. "\t" .. size
    end
    return sha2.md5(table.concat(lines, "\n"))
end

-- The open book's fingerprint, or nil for a non-EPUB or an unreadable file.
-- Cached in the book's sidecar: the file's chapters don't change.
function Fingerprint.forDocument(ui)
    local document = ui and ui.document
    local file = document and document.file
    if not file or not file:lower():match("%.epub$") then return nil end
    local state = ui.doc_settings:readSetting("readest_sync") or {}
    if state.content_fingerprint_v1 then return state.content_fingerprint_v1 end
    if not document.getDocumentFileContent then return nil end

    local ok, fingerprint = pcall(function()
        local container = document:getDocumentFileContent("META-INF/container.xml")
        local opf_path = container and container:match("full%-path%s*=%s*[\"']([^\"']+)[\"']")
        if not opf_path then return nil end
        opf_path = decodeEntities(opf_path)
        local opf = document:getDocumentFileContent(opf_path)
        if not opf then return nil end
        local sizes = Fingerprint.readZipSizes(file)
        if not sizes then return nil end
        return Fingerprint.compute(Fingerprint.spinePaths(opf, opf_path), sizes)
    end)
    if not ok then
        logger.warn("ReadestSync: cannot fingerprint", file, fingerprint)
        return nil
    end
    if fingerprint then
        state.content_fingerprint_v1 = fingerprint
        ui.doc_settings:saveSetting("readest_sync", state)
    end
    return fingerprint
end

return Fingerprint
