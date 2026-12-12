-- Fork: progress sync over the user's own WebDAV server, in the same files
-- Readest's WebDAV sync uses (apps/readest-app/src/services/sync/file/):
--
--   <rootPath>/Readest/books/<bookHash>/config.json   progress + notes
--   <rootPath>/Readest/pairs/<metaHash>/<bookHash>.json  paired-copy pointer
--
-- KOReader writes its position as an xpointer only and leaves `location`
-- (Readest's CFI) out; Readest converts the xpointer when it pulls, and
-- writes an xpointer beside its CFI when it pushes. Notes, and any fields
-- this file doesn't know, are kept as they are on every write.
--
-- Everything here is synchronous; readest_webdavclient.lua runs it in a
-- worker process so the reader never waits on the network.

local json = require("json")
local Furthest = require("readest_furthest")

local WebDav = {}
WebDav.__index = WebDav

WebDav.WRITER_VERSION = "koreader-webdav-1"

local HASH_PATTERN = "^%x+$"

local function isHash(s)
    return type(s) == "string" and #s == 32 and s:match(HASH_PATTERN) ~= nil and s:lower() == s
end

-- JSON arrays need a marker so an empty one encodes as [] (both KOReader's
-- rapidjson and the tests' dkjson honour __jsontype).
local function asArray(t)
    if type(t) ~= "table" then t = {} end
    if getmetatable(t) == nil then setmetatable(t, { __jsontype = "array" }) end
    return t
end

local function normalizeRootPath(path)
    path = (path or ""):gsub("^%s+", ""):gsub("%s+$", "")
    if path == "" then return "" end
    if path:sub(1, 1) ~= "/" then path = "/" .. path end
    return (path:gsub("/+$", ""))
end

-- Percent-encode each path segment, keeping "/" and existing %-escapes, as
-- the app's encodePath does.
local function encodePath(path)
    return (path:gsub("[^%w%-%._~/%%!$&'()*+,;=:@]", function(c)
        return string.format("%%%02X", c:byte())
    end))
end

local function percentDecode(s)
    return (s:gsub("%%(%x%x)", function(hex) return string.char(tonumber(hex, 16)) end))
end

-- opts: url, username, password, root_path, and optionally request (a
-- function(method, url, body, headers) -> status, body | nil, err; tests
-- inject one, production uses KOReader's socket.http).
function WebDav.new(opts)
    local self = setmetatable({}, WebDav)
    self.base_url = (opts.url or ""):gsub("/+$", "")
    self.username = opts.username or ""
    self.password = opts.password or ""
    self.root = normalizeRootPath(opts.root_path)
    self.request = opts.request or WebDav.httpRequest
    return self
end

function WebDav.httpRequest(method, url, body, headers, username, password)
    local http = require("socket.http")
    local ltn12 = require("ltn12")
    local socket = require("socket")
    local socketutil = require("socketutil")
    local sink = {}
    headers = headers or {}
    if body then headers["Content-Length"] = tostring(#body) end
    socketutil:set_timeout(socketutil.LARGE_BLOCK_TIMEOUT, socketutil.LARGE_TOTAL_TIMEOUT)
    local code, _, status = socket.skip(1, http.request{
        url      = url,
        method   = method,
        headers  = headers,
        user     = username,
        password = password,
        source   = body and ltn12.source.string(body) or nil,
        sink     = socketutil.table_sink(sink),
    })
    socketutil:reset_timeout()
    if type(code) ~= "number" then return nil, tostring(status or code) end
    return code, table.concat(sink)
end

function WebDav:path(...)
    local parts = { self.root, "Readest", ... }
    return table.concat(parts, "/")
end

function WebDav:send(method, path, body, headers)
    local status, response = self.request(method, self.base_url .. encodePath(path), body,
        headers or {}, self.username, self.password)
    if not status then error({ network = true, message = response }, 0) end
    if status == 401 or status == 403 then
        error({ auth = true, status = status, message = "authentication failed" }, 0)
    end
    return status, response
end

-- Body of a file, or nil when it doesn't exist.
function WebDav:get(path)
    local status, body = self:send("GET", path)
    if status == 404 then return nil end
    if status < 200 or status >= 300 then
        error({ status = status, message = "GET failed" }, 0)
    end
    return body
end

function WebDav:getJson(path)
    local body = self:get(path)
    if not body or body == "" then return nil end
    local ok, value = pcall(json.decode, body)
    if ok and type(value) == "table" then return value end
    return nil
end

-- Create each folder from the Readest root down to `dir` (MKCOL answers 405
-- for one that already exists).
function WebDav:ensureDir(...)
    local parts = { ... }
    for i = 0, #parts do
        local status = self:send("MKCOL", self:path(unpack(parts, 1, i)))
        if status ~= 201 and status ~= 405 and (status < 200 or status >= 300) then
            error({ status = status, message = "cannot create folder" }, 0)
        end
    end
end

-- PUT, creating the parent folders when the server says they're missing.
function WebDav:put(path, body, dir_parts)
    local headers = { ["Content-Type"] = "application/json" }
    local status = self:send("PUT", path, body, headers)
    if status == 404 or status == 409 then
        self:ensureDir(unpack(dir_parts))
        status = self:send("PUT", path, body, headers)
    end
    if status < 200 or status >= 300 then
        error({ status = status, message = "PUT failed" }, 0)
    end
end

-- Names of the files directly inside a folder; empty when it doesn't exist.
function WebDav:list(path)
    local body = '<?xml version="1.0" encoding="utf-8"?>'
        .. '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
    local status, response = self:send("PROPFIND", path .. "/", body,
        { ["Depth"] = "1", ["Content-Type"] = "application/xml" })
    if status == 404 then return {} end
    if status ~= 207 then error({ status = status, message = "PROPFIND failed" }, 0) end
    local names = {}
    for href in (response or ""):gmatch("<[%w_]*:?href>%s*(.-)%s*</[%w_]*:?href>") do
        local name = percentDecode(href):match("([^/]+)/?$")
        if name then names[#names + 1] = name end
    end
    return names
end

function WebDav:configPath(book_hash)
    return self:path("books", book_hash, "config.json")
end

function WebDav:readConfig(book_hash)
    local payload = self:getJson(self:configPath(book_hash))
    if payload and payload.schemaVersion == 1 and type(payload.config) == "table" then
        return payload
    end
    return nil
end

local function configClock(payload)
    return tonumber(payload.config.updatedAt) or tonumber(payload.updatedAt) or 0
end

-- Configs of this book's paired copies: the other files with a pointer under
-- pairs/<metaHash>/ that has the same content fingerprint. Best effort, like
-- the app: a copy that can't be read is skipped.
function WebDav:readPairedConfigs(book_hash, meta_hash, fingerprint)
    local configs = {}
    if not (isHash(meta_hash) and fingerprint) then return configs end
    local ok, names = pcall(self.list, self, self:path("pairs", meta_hash))
    if not ok then
        if type(names) == "table" and names.auth then error(names, 0) end
        return configs
    end
    for _, name in ipairs(names) do
        local other = name:match("^(.+)%.json$")
        if isHash(other) and other ~= book_hash then
            local read_ok, payload = pcall(function()
                local pair = self:getJson(self:path("pairs", meta_hash, name))
                if not pair or pair.schemaVersion ~= 1 or pair.bookHash ~= other
                        or pair.metaHash ~= meta_hash or pair.contentFingerprint ~= fingerprint then
                    return nil
                end
                return self:readConfig(other)
            end)
            if read_ok and payload then
                configs[#configs + 1] = payload
            elseif not read_ok and type(payload) == "table" and payload.auth then
                error(payload, 0)
            end
        end
    end
    return configs
end

-- The newest position across this book and its paired copies, shaped like a
-- Readest Cloud config row ({ xpointer, progress, updatedAt }), or nil.
function WebDav:pullConfig(book_hash, meta_hash, fingerprint)
    local newest
    local own = self:readConfig(book_hash)
    local candidates = own and { own } or {}
    for _, payload in ipairs(self:readPairedConfigs(book_hash, meta_hash, fingerprint)) do
        candidates[#candidates + 1] = payload
    end
    for _, payload in ipairs(candidates) do
        if not newest or configClock(payload) > configClock(newest) then newest = payload end
    end
    if not newest then return nil end
    -- The furthest place read merges across every copy, whichever has the
    -- newest position.
    local furthest
    for _, payload in ipairs(candidates) do
        furthest = Furthest.merge(furthest, Furthest.normalize(payload.config.furthest))
    end
    return {
        xpointer = newest.config.xpointer,
        progress = newest.config.progress,
        updatedAt = configClock(newest),
        writerVersion = newest.writerVersion,
        furthest = furthest,
        deviceName = newest.writerDeviceName,
    }
end

-- Write this device's position into the book's config.json. Keeps the notes
-- and every other field there. If another device saved a newer position in
-- the meantime, that one is kept (as Readest Cloud's merge does).
-- Returns "written" or "kept".
function WebDav:pushConfig(book_hash, meta_hash, config, device_id)
    local path = self:configPath(book_hash)
    local payload = self:readConfig(book_hash)
    local remote_furthest = payload and Furthest.normalize(payload.config.furthest)
    local furthest = Furthest.merge(Furthest.normalize(config.furthest), remote_furthest)
    if payload and configClock(payload) > (tonumber(config.updatedAt) or 0) then
        -- Keep the newer position, but a further place read still gets written.
        if furthest and not Furthest.same(furthest, remote_furthest) then
            payload.config.furthest = furthest
            self:put(path, json.encode(payload), { "books", book_hash })
        end
        return "kept"
    end
    payload = payload or { schemaVersion = 1, bookHash = book_hash }
    payload.metaHash = payload.metaHash or meta_hash
    payload.booknotes = asArray(payload.booknotes)
    -- No location: the CFI there would point at the previous position.
    payload.config = {
        progress = config.progress,
        xpointer = config.xpointer,
        updatedAt = config.updatedAt,
        furthest = furthest,
    }
    payload.writerDeviceId = device_id
    payload.writerDeviceName = config.deviceName
    payload.writerVersion = WebDav.WRITER_VERSION
    payload.updatedAt = os.time() * 1000
    self:put(path, json.encode(payload), { "books", book_hash })
    return "written"
end

-- Fork: this device's own record for the book, under books/<hash>/devices/.
-- Each device writes only its own file, so devices never overwrite each other,
-- and any device can list them all (see pullDevices). Nothing is written for a
-- book whose page was never turned (position clock 0).
function WebDav:pushDeviceRecord(book_hash, config, device_id)
    local progress = config.progress
    local clock = tonumber(config.updatedAt) or 0
    local page = type(progress) == "table" and tonumber(progress[1])
    local total = type(progress) == "table" and tonumber(progress[2])
    if not (device_id and page and total and total > 0 and clock > 0) then return false end
    local record = {
        schemaVersion = 1,
        deviceId = device_id,
        deviceName = config.deviceName,
        fraction = math.min(1, math.max(0, page / total)),
        progress = { page, total },
        positionAt = clock,
    }
    self:put(self:path("books", book_hash, "devices", device_id .. ".json"),
        json.encode(record), { "books", book_hash, "devices" })
    return true
end

-- Hashes of this book's paired copies (same metadata and content fingerprint).
function WebDav:readPairedHashes(book_hash, meta_hash, fingerprint)
    local hashes = {}
    if not (isHash(meta_hash) and fingerprint) then return hashes end
    local ok, names = pcall(self.list, self, self:path("pairs", meta_hash))
    if not ok then
        if type(names) == "table" and names.auth then error(names, 0) end
        return hashes
    end
    for _, name in ipairs(names) do
        local other = name:match("^(.+)%.json$")
        if isHash(other) and other ~= book_hash then
            local read_ok, valid = pcall(function()
                local pair = self:getJson(self:path("pairs", meta_hash, name))
                return pair and pair.schemaVersion == 1 and pair.bookHash == other
                    and pair.metaHash == meta_hash and pair.contentFingerprint == fingerprint
            end)
            if read_ok and valid then
                hashes[#hashes + 1] = other
            elseif not read_ok and type(valid) == "table" and valid.auth then
                error(valid, 0)
            end
        end
    end
    return hashes
end

-- Every device that reads this book, and its paired copies: one row per
-- device (its latest reading), the most recently read first. Best effort:
-- a file or folder that can't be read is skipped.
function WebDav:pullDevices(book_hash, meta_hash, fingerprint)
    local hashes = { book_hash }
    for _, other in ipairs(self:readPairedHashes(book_hash, meta_hash, fingerprint)) do
        hashes[#hashes + 1] = other
    end
    local latest = {}
    for _, hash in ipairs(hashes) do
        local ok, names = pcall(self.list, self, self:path("books", hash, "devices"))
        if not ok then
            if type(names) == "table" and names.auth then error(names, 0) end
            names = {}
        end
        for _, name in ipairs(names) do
            local id = name:match("^([%w_%-]+)%.json$")
            if id then
                local read_ok, record = pcall(self.getJson, self, self:path("books", hash, "devices", name))
                if not read_ok and type(record) == "table" and record.auth then error(record, 0) end
                if read_ok and type(record) == "table" and record.schemaVersion == 1
                        and type(record.deviceId) == "string" and record.deviceId:match("^[%w_%-]+$")
                        and type(record.fraction) == "number" and record.fraction >= 0 and record.fraction <= 1
                        and type(record.positionAt) == "number" then
                    local known = latest[record.deviceId]
                    if not known or record.positionAt > known.positionAt then
                        latest[record.deviceId] = record
                    end
                end
            end
        end
    end
    local devices = {}
    for _, record in pairs(latest) do devices[#devices + 1] = record end
    table.sort(devices, function(a, b)
        if a.positionAt ~= b.positionAt then return a.positionAt > b.positionAt end
        return a.deviceId < b.deviceId
    end)
    return devices
end

-- Publish this copy's pointer so paired copies (on Readest or KOReader) can
-- find it. Same format as the app's buildPairEntry.
function WebDav:pushPairEntry(book_hash, meta_hash, fingerprint)
    if not (isHash(meta_hash) and fingerprint) then return end
    local body = json.encode({
        schemaVersion = 1,
        bookHash = book_hash,
        metaHash = meta_hash,
        contentFingerprint = fingerprint,
        updatedAt = os.time() * 1000,
    })
    self:put(self:path("pairs", meta_hash, book_hash .. ".json"), body, { "pairs", meta_hash })
end

-- Reachability and credentials check for the settings menu.
function WebDav:testConnection()
    local body = '<?xml version="1.0" encoding="utf-8"?>'
        .. '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>'
    local status = self:send("PROPFIND", (self.root ~= "" and self.root or "") .. "/", body,
        { ["Depth"] = "0", ["Content-Type"] = "application/xml" })
    if status ~= 207 and (status < 200 or status >= 300) then
        error({ status = status, message = "server answered " .. tostring(status) }, 0)
    end
    return true
end

WebDav._isHash = isHash
WebDav._encodePath = encodePath

return WebDav
