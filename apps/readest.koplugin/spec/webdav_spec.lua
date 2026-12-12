require("spec_helper")
require("spec.koreader_stubs")
local json = require("json")
local WebDav = require("readest_webdav")

-- Fork: WebDAV progress sync. An in-memory WebDAV server stands in for the
-- network; the files it holds are the ones Readest's WebDAV sync uses.

local BASE = "https://dav.example.com/remote.php/dav/files/me"
local ROOT = "/data/readest"
local META = string.rep("a", 32)
local FULL = string.rep("1", 32) -- ReadAloud EPUB3 (on the phone)
local STRIPPED = string.rep("2", 32) -- same file without audio (on the Kindle)
local FP = "fingerprint-1"

local function decode(s)
    return (s:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end))
end

local function parent(path) return path:match("^(.*)/[^/]+$") or "" end

-- A tiny WebDAV server: files and folders by path, plus a request log.
local function server(opts)
    opts = opts or {}
    local s = { files = {}, dirs = { [""] = true }, log = {} }
    local function mkdirs(path)
        local acc = ""
        for part in path:gmatch("[^/]+") do
            acc = acc .. "/" .. part
            s.dirs[acc] = true
        end
    end
    function s.put(path, body) mkdirs(parent(path)); s.files[path] = body end
    function s.request(method, url, body, headers, user, pass)
        assert.are.equal(BASE, url:sub(1, #BASE))
        local path = decode(url:sub(#BASE + 1)):gsub("/$", "")
        s.log[#s.log + 1] = method .. " " .. path
        if opts.status then return opts.status, "" end
        if user ~= "me" or pass ~= "secret" then return 401, "" end
        if method == "GET" then
            local file = s.files[path]
            if file then return 200, file end
            return 404, ""
        elseif method == "PUT" then
            if not s.dirs[parent(path)] then return 409, "" end
            s.files[path] = body
            s.last_put = { path = path, headers = headers }
            return 201, ""
        elseif method == "MKCOL" then
            if s.dirs[path] then return 405, "" end
            if not s.dirs[parent(path)] then return 409, "" end
            s.dirs[path] = true
            return 201, ""
        elseif method == "PROPFIND" then
            if not s.dirs[path] then return 404, "" end
            local xml = { "<d:multistatus xmlns:d=\"DAV:\">",
                "<d:response><d:href>/remote.php/dav/files/me" .. path .. "/</d:href></d:response>" }
            for file in pairs(s.files) do
                if parent(file) == path then
                    xml[#xml + 1] = "<d:response><d:href>/remote.php/dav/files/me" .. file
                        .. "</d:href></d:response>"
                end
            end
            xml[#xml + 1] = "</d:multistatus>"
            return 207, table.concat(xml)
        end
        return 405, ""
    end
    mkdirs(ROOT)
    return s
end

local function dav(s, root)
    return WebDav.new({ url = BASE .. "/", username = "me", password = "secret",
        root_path = root or ROOT, request = s.request })
end

local function configPath(hash) return ROOT .. "/Readest/books/" .. hash .. "/config.json" end
local function pairPath(hash) return ROOT .. "/Readest/pairs/" .. META .. "/" .. hash .. ".json" end

local function appConfig(hash, updated_at, xpointer, extra)
    local payload = {
        schemaVersion = 1, bookHash = hash, metaHash = META,
        config = { location = "epubcfi(/6/8!/4/2/1:0)", xpointer = xpointer,
            progress = { 12, 300 }, updatedAt = updated_at },
        booknotes = { { id = "n1", type = "annotation", cfi = "epubcfi(/6/8!/4/2,/1:0,/1:5)" } },
        writerDeviceId = "phone", writerVersion = "readest-webdav-1", updatedAt = updated_at,
    }
    for k, v in pairs(extra or {}) do payload[k] = v end
    return json.encode(payload)
end

local function pointer(hash, fingerprint, meta)
    return json.encode({ schemaVersion = 1, bookHash = hash, metaHash = meta or META,
        contentFingerprint = fingerprint, updatedAt = 1 })
end

describe("WebDav paths", function()
    it("puts Readest's folder under the root path, like the app", function()
        local d = dav(server())
        assert.are.equal("/data/readest/Readest/books/x/config.json", d:path("books", "x", "config.json"))
        assert.are.equal("/Readest/books/x", dav(server(), "/"):path("books", "x"))
        assert.are.equal("/Readest/books/x", dav(server(), ""):path("books", "x"))
        assert.are.equal("/a/b/Readest", dav(server(), "a/b/"):path())
    end)

    it("percent-encodes spaces and keeps slashes", function()
        assert.are.equal("/My%20Books/Readest", WebDav._encodePath("/My Books/Readest"))
    end)
end)

-- Fork: the furthest place read lives in config.furthest.
local function withFurthest(body, furthest)
    local payload = json.decode(body)
    payload.config.furthest = furthest
    return json.encode(payload)
end

local function furthestAt(fraction, over)
    local record = { epoch = 0, fraction = fraction, reachedAt = 100, xpointer = "/body/f" .. fraction }
    for k, v in pairs(over or {}) do record[k] = v end
    return record
end

describe("WebDav:pullConfig", function()
    it("returns the larger furthest place read of this copy and its paired copy", function()
        local s = server()
        s.put(configPath(STRIPPED), withFurthest(appConfig(STRIPPED, 100, "/body/a"), furthestAt(0.3)))
        s.put(configPath(FULL), withFurthest(appConfig(FULL, 50, "/body/b"), furthestAt(0.7)))
        s.put(pairPath(FULL), pointer(FULL, FP))
        assert.are.equal(0.7, dav(s):pullConfig(STRIPPED, META, FP).furthest.fraction)
    end)
    it("returns the furthest place read even when a paired copy has the newer position", function()
        local s = server()
        s.put(configPath(STRIPPED), withFurthest(appConfig(STRIPPED, 100, "/body/a"), furthestAt(0.9)))
        s.put(configPath(FULL), appConfig(FULL, 500, "/body/b"))
        s.put(pairPath(FULL), pointer(FULL, FP))
        local config = dav(s):pullConfig(STRIPPED, META, FP)
        assert.are.equal("/body/b", config.xpointer)
        assert.are.equal(0.9, config.furthest.fraction)
    end)
    it("returns the book's own position", function()
        local s = server()
        s.put(configPath(STRIPPED), appConfig(STRIPPED, 100, "/body/DocFragment[3]/body/p[2]"))
        local config = dav(s):pullConfig(STRIPPED, META, FP)
        assert.are.equal("/body/DocFragment[3]/body/p[2]", config.xpointer)
        assert.are.equal(100, config.updatedAt)
        assert.same({ 12, 300 }, config.progress)
    end)

    it("is nil when no copy has a position", function()
        assert.is_nil(dav(server()):pullConfig(STRIPPED, META, FP))
    end)

    it("takes a newer position from a paired copy with the same chapters", function()
        local s = server()
        s.put(configPath(STRIPPED), appConfig(STRIPPED, 100, "/body/DocFragment[3]/body/p[2]"))
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        s.put(pairPath(FULL), pointer(FULL, FP))
        s.put(pairPath(STRIPPED), pointer(STRIPPED, FP))
        local config = dav(s):pullConfig(STRIPPED, META, FP)
        assert.are.equal("/body/DocFragment[9]/body/p[1]", config.xpointer)
        assert.are.equal(200, config.updatedAt)
    end)

    it("keeps its own position when it is the newest", function()
        local s = server()
        s.put(configPath(STRIPPED), appConfig(STRIPPED, 300, "/body/DocFragment[3]/body/p[2]"))
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        s.put(pairPath(FULL), pointer(FULL, FP))
        assert.are.equal("/body/DocFragment[3]/body/p[2]", dav(s):pullConfig(STRIPPED, META, FP).xpointer)
    end)

    it("ignores a copy whose chapters differ", function()
        local s = server()
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        s.put(pairPath(FULL), pointer(FULL, "other-fingerprint"))
        assert.is_nil(dav(s):pullConfig(STRIPPED, META, FP))
    end)

    it("ignores a pointer that doesn't describe its own file", function()
        local s = server()
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        s.put(pairPath(FULL), pointer(STRIPPED, FP))
        assert.is_nil(dav(s):pullConfig(STRIPPED, META, FP))
    end)

    it("doesn't look for copies without a fingerprint", function()
        local s = server()
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        s.put(pairPath(FULL), pointer(FULL, FP))
        assert.is_nil(dav(s):pullConfig(STRIPPED, META, nil))
        for _, entry in ipairs(s.log) do assert.is_nil(entry:match("^PROPFIND")) end
    end)

    it("reports a failed login instead of treating it as no position", function()
        local s = server({ status = 401 })
        local ok, err = pcall(dav(s).pullConfig, dav(s), STRIPPED, META, FP)
        assert.is_false(ok)
        assert.is_true(err.auth)
    end)
end)

describe("WebDav:pushConfig", function()
    local config = { progress = { 40, 900 }, xpointer = "/body/DocFragment[5]/body/p[7]", updatedAt = 500 }

    it("creates the book's folders and writes KOReader's position", function()
        local s = server()
        assert.are.equal("written", dav(s):pushConfig(STRIPPED, META, config, "kindle"))
        local saved = json.decode(s.files[configPath(STRIPPED)])
        assert.are.equal(1, saved.schemaVersion)
        assert.are.equal(STRIPPED, saved.bookHash)
        assert.are.equal(META, saved.metaHash)
        assert.are.equal("/body/DocFragment[5]/body/p[7]", saved.config.xpointer)
        assert.are.equal(500, saved.config.updatedAt)
        assert.is_nil(saved.config.location)
        assert.are.equal("kindle", saved.writerDeviceId)
        assert.are.equal("koreader-webdav-1", saved.writerVersion)
        -- The app iterates booknotes, so it must be an array even when empty.
        assert.truthy(s.files[configPath(STRIPPED)]:find('"booknotes":%[%]'))
    end)

    it("keeps the notes and other fields, and drops Readest's old CFI", function()
        local s = server()
        s.put(configPath(STRIPPED), appConfig(STRIPPED, 100, "/body/DocFragment[3]/body/p[2]",
            { referencePageCount = 321 }))
        dav(s):pushConfig(STRIPPED, META, config, "kindle")
        local saved = json.decode(s.files[configPath(STRIPPED)])
        assert.are.equal("n1", saved.booknotes[1].id)
        assert.are.equal(321, saved.referencePageCount)
        assert.is_nil(saved.config.location)
        assert.are.equal("/body/DocFragment[5]/body/p[7]", saved.config.xpointer)
    end)

    it("keeps a newer position another device saved", function()
        local s = server()
        local newer = appConfig(STRIPPED, 900, "/body/DocFragment[8]/body/p[1]")
        s.put(configPath(STRIPPED), newer)
        assert.are.equal("kept", dav(s):pushConfig(STRIPPED, META, config, "kindle"))
        assert.are.equal(newer, s.files[configPath(STRIPPED)])
    end)

    it("writes this device's name beside its id", function()
        local s = server()
        dav(s):pushConfig(STRIPPED, META, { progress = { 40, 900 }, xpointer = "/body/x", updatedAt = 500,
            deviceName = "Bedroom Kindle" }, "kindle")
        assert.are.equal("Bedroom Kindle", json.decode(s.files[configPath(STRIPPED)]).writerDeviceName)
    end)
    it("returns the name of the device whose position is newest", function()
        local s = server()
        s.put(configPath(STRIPPED), appConfig(STRIPPED, 100, "/body/a", { writerDeviceName = "Old one" }))
        s.put(configPath(FULL), appConfig(FULL, 500, "/body/b", { writerDeviceName = "Phone" }))
        s.put(pairPath(FULL), pointer(FULL, FP))
        assert.are.equal("Phone", dav(s):pullConfig(STRIPPED, META, FP).deviceName)
    end)
    it("writes the furthest place read with the position", function()
        local s = server()
        dav(s):pushConfig(STRIPPED, META, { progress = { 40, 900 }, xpointer = "/body/x", updatedAt = 500,
            furthest = furthestAt(0.6) }, "kindle")
        assert.are.equal(0.6, json.decode(s.files[configPath(STRIPPED)]).config.furthest.fraction)
    end)

    it("never replaces a larger furthest place read already there", function()
        local s = server()
        s.put(configPath(STRIPPED), withFurthest(appConfig(STRIPPED, 100, "/body/a"), furthestAt(0.8)))
        dav(s):pushConfig(STRIPPED, META, { progress = { 40, 900 }, xpointer = "/body/x", updatedAt = 500,
            furthest = furthestAt(0.3) }, "kindle")
        assert.are.equal(0.8, json.decode(s.files[configPath(STRIPPED)]).config.furthest.fraction)
    end)

    it("writes a further place read even while it keeps a newer position", function()
        local s = server()
        s.put(configPath(STRIPPED), withFurthest(appConfig(STRIPPED, 900, "/body/new"), furthestAt(0.3)))
        local outcome = dav(s):pushConfig(STRIPPED, META, { progress = { 40, 900 }, xpointer = "/body/x",
            updatedAt = 500, furthest = furthestAt(0.8) }, "kindle")
        assert.are.equal("kept", outcome)
        local saved = json.decode(s.files[configPath(STRIPPED)])
        assert.are.equal("/body/new", saved.config.xpointer)
        assert.are.equal(900, saved.config.updatedAt)
        assert.are.equal(0.8, saved.config.furthest.fraction)
    end)

    it("writes nothing when it keeps a newer position and the furthest has no news", function()
        local s = server()
        local newer = withFurthest(appConfig(STRIPPED, 900, "/body/new"), furthestAt(0.8))
        s.put(configPath(STRIPPED), newer)
        dav(s):pushConfig(STRIPPED, META, { progress = { 40, 900 }, xpointer = "/body/x", updatedAt = 500,
            furthest = furthestAt(0.3) }, "kindle")
        assert.are.equal(newer, s.files[configPath(STRIPPED)])
    end)

    it("fails on a server error", function()
        local ok, err = pcall(function() dav(server({ status = 500 })):pushConfig(STRIPPED, META, config, "k") end)
        assert.is_false(ok)
        assert.are.equal(500, err.status)
    end)
end)

describe("WebDav:pushPairEntry", function()
    it("writes the same pointer the app writes", function()
        local s = server()
        dav(s):pushPairEntry(STRIPPED, META, FP)
        local saved = json.decode(s.files[pairPath(STRIPPED)])
        assert.are.equal(1, saved.schemaVersion)
        assert.are.equal(STRIPPED, saved.bookHash)
        assert.are.equal(META, saved.metaHash)
        assert.are.equal(FP, saved.contentFingerprint)
    end)

    it("is found by the other copy's pull", function()
        local s = server()
        s.put(configPath(FULL), appConfig(FULL, 200, "/body/DocFragment[9]/body/p[1]"))
        dav(s):pushPairEntry(FULL, META, FP)
        assert.are.equal("/body/DocFragment[9]/body/p[1]", dav(s):pullConfig(STRIPPED, META, FP).xpointer)
    end)

    it("does nothing without a metaHash or fingerprint", function()
        local s = server()
        dav(s):pushPairEntry(STRIPPED, nil, FP)
        dav(s):pushPairEntry(STRIPPED, META, nil)
        assert.are.equal(0, #s.log)
    end)
end)

describe("WebDav:list", function()
    it("reads hrefs whatever the namespace prefix", function()
        local d = WebDav.new({ url = BASE, root_path = "/", request = function()
            return 207, '<multistatus xmlns="DAV:"><response><href>/x/pairs/</href></response>'
                .. '<response><href>/x/pairs/' .. FULL .. '.json</href></response>'
                .. '<D:response><D:href>/x/pairs/My%20File.json</D:href></D:response></multistatus>'
        end })
        assert.same({ "pairs", FULL .. ".json", "My File.json" }, d:list("/x/pairs"))
    end)
end)

-- Fork: each device writes its own record under the book's devices/ folder, so
-- the Devices list can show who reads the book and how far along each one is.
describe("WebDav device records", function()
    local function devicePath(hash, id) return ROOT .. "/Readest/books/" .. hash .. "/devices/" .. id .. ".json" end
    local function record(id, fraction, at, name)
        return json.encode({ schemaVersion = 1, deviceId = id, deviceName = name,
            fraction = fraction, progress = { fraction * 100, 100 }, positionAt = at })
    end

    it("writes this device's record with its name, place and last page turn", function()
        local s = server()
        local wrote = dav(s):pushDeviceRecord(STRIPPED, { progress = { 30, 100 }, updatedAt = 5000,
            deviceName = "Kindle" }, "kindle-1")
        assert.is_true(wrote)
        local saved = json.decode(s.files[devicePath(STRIPPED, "kindle-1")])
        assert.are.equal(1, saved.schemaVersion)
        assert.are.equal("kindle-1", saved.deviceId)
        assert.are.equal("Kindle", saved.deviceName)
        assert.are.equal(0.3, saved.fraction)
        assert.same({ 30, 100 }, saved.progress)
        assert.are.equal(5000, saved.positionAt)
    end)
    it("writes nothing for a book whose page was never turned", function()
        local s = server()
        assert.is_false(dav(s):pushDeviceRecord(STRIPPED, { progress = { 30, 100 }, updatedAt = 0 }, "k"))
        assert.is_nil(s.files[devicePath(STRIPPED, "k")])
    end)
    it("lists the devices of this book, newest first, skipping files it can't read", function()
        local s = server()
        s.put(devicePath(STRIPPED, "a"), record("a", 0.3, 100, "Phone"))
        s.put(devicePath(STRIPPED, "b"), record("b", 0.7, 900, "Kindle"))
        s.put(devicePath(STRIPPED, "junk"), "not json")
        local devices = dav(s):pullDevices(STRIPPED, META, FP)
        assert.are.equal(2, #devices)
        assert.are.equal("b", devices[1].deviceId)
        assert.are.equal("a", devices[2].deviceId)
    end)
    it("also lists the devices of a paired copy", function()
        local s = server()
        s.put(devicePath(STRIPPED, "a"), record("a", 0.3, 100, "Phone"))
        s.put(devicePath(FULL, "k"), record("k", 0.9, 800, "Kindle"))
        s.put(pairPath(FULL), pointer(FULL, FP))
        local devices = dav(s):pullDevices(STRIPPED, META, FP)
        assert.are.equal("k", devices[1].deviceId)
        assert.are.equal("a", devices[2].deviceId)
    end)
    it("keeps the latest reading when a device appears twice", function()
        local s = server()
        s.put(devicePath(STRIPPED, "a"), record("a", 0.3, 100))
        s.put(devicePath(FULL, "a"), record("a", 0.5, 500))
        s.put(pairPath(FULL), pointer(FULL, FP))
        local devices = dav(s):pullDevices(STRIPPED, META, FP)
        assert.are.equal(1, #devices)
        assert.are.equal(0.5, devices[1].fraction)
    end)
    it("gives an empty list when nothing is there", function()
        assert.same({}, dav(server()):pullDevices(STRIPPED, META, FP))
    end)
end)
