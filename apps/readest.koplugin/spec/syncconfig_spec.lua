-- syncconfig_spec.lua
-- Tests for SyncConfig's metadata hash — the cross-device book fingerprint
-- that must stay CONSISTENT with Readest's getMetadataHashInfo in
-- apps/readest-app/src/utils/book.ts. The hash-source fixtures here mirror
-- src/__tests__/utils/metadata-hash-info.test.ts: same inputs must produce
-- the same "title|authors|identifiers[|pdf-or-html-filename]" string on both sides,
-- because md5 of that string is the fleet-wide book identity.
--
-- Expected hashes are computed through the same (stubbed) ffi/sha2 module the
-- production code holds, so assertions pin the exact hash INPUT — md5 itself
-- is identical in both languages.

require("spec_helper")
require("spec.koreader_stubs")

local SyncConfig = require("readest_syncconfig")
local sha2 = require("ffi/sha2")

-- Minimal ui fake: doc_settings backed by a plain table, so getMetaHash's
-- cache writes are observable.
local function fakeUI(o)
    o = o or {}
    local values = {
        doc_props = o.doc_props or {},
        doc_path = o.doc_path,
        partial_md5_checksum = o.checksum,
        readest_sync = o.readest_sync,
    }
    return {
        doc_settings = {
            readSetting = function(_, k) return values[k] end,
            saveSetting = function(_, k, v) values[k] = v end,
        },
        _values = values,
    }
end

local function fakeStore(rows)
    return {
        _getRowRaw = function(_, hash) return rows[hash] end,
    }
end

describe("SyncConfig:getMetadataHashInfo", function()
    it("builds the same hash source as Readest for a plain book", function()
        local ui = fakeUI({
            doc_props = {
                title = "The Great Gatsby",
                authors = "F. Scott Fitzgerald",
                identifiers = "9780743273565",
            },
            doc_path = "/books/gatsby.epub",
        })
        local info = SyncConfig:getMetadataHashInfo(ui)
        assert.are.equal("The Great Gatsby|F. Scott Fitzgerald|9780743273565", info.hash_source)
        assert.are.equal(sha2.md5("The Great Gatsby|F. Scott Fitzgerald|9780743273565"),
            info.meta_hash)
    end)

    it("salts PDF hashes with the base filename (issue #5411)", function()
        local props = { title = "PowerPoint Presentation", authors = "Alice Author" }
        local pdf = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = props, doc_path = "/books/lecture-01.pdf",
        }))
        assert.are.equal("PowerPoint Presentation|Alice Author||lecture-01", pdf.hash_source)
    end)

    it("does not salt non-PDF formats", function()
        local props = { title = "PowerPoint Presentation", authors = "Alice Author" }
        local epub = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = props, doc_path = "/books/lecture-01.epub",
        }))
        assert.are.equal("PowerPoint Presentation|Alice Author|", epub.hash_source)
    end)

    it("gives distinct PDFs with identical metadata distinct hashes", function()
        local props = { title = "PowerPoint Presentation", authors = "Alice Author" }
        local a = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = props, doc_path = "/books/lecture-01.pdf",
        }))
        local b = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = props, doc_path = "/books/lecture-02.pdf",
        }))
        assert.are_not.equal(a.meta_hash, b.meta_hash)
    end)

    it("gives per-chapter HTML files of one book distinct hashes (issue #7313)", function()
        -- legado.koplugin caches each chapter as its own .html file and
        -- reports the book's title and author for every one of them.
        local props = { title = "Sword Coming", authors = "Fenghuo Xizhuhou" }
        local hashes = {}
        for _, name in ipairs({ "0001.html", "0002.htm", "0003.xhtml", "0004.xhtm", "0005.mhtml", "0006.mht" }) do
            local info = SyncConfig:getMetadataHashInfo(fakeUI({
                doc_props = props, doc_path = "/legado/cache/" .. name,
            }))
            assert.are.equal("Sword Coming|Fenghuo Xizhuhou||" .. name:match("^(.*)%."), info.hash_source)
            assert.is_nil(hashes[info.meta_hash])
            hashes[info.meta_hash] = true
        end
    end)

    it("keeps the salt when the title already fell back to the filename", function()
        -- Readest hashes "report||" + "|report" for a metadata-less PDF: the
        -- title fallback happens before hashing, then the salt is appended
        -- regardless. Same double appearance here.
        local info = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = {}, doc_path = "/books/report.pdf",
        }))
        assert.are.equal("report|||report", info.hash_source)
    end)

    it("prefers uuid over other identifier schemes regardless of order", function()
        -- Readest's getPreferredIdentifier walks schemes in priority order
        -- (uuid > calibre > isbn); the identifier listing order must not
        -- change the winner.
        local first = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = { title = "T", identifiers = "urn:uuid:abc\ncalibre:99" },
            doc_path = "/books/t.epub",
        }))
        local second = SyncConfig:getMetadataHashInfo(fakeUI({
            doc_props = { title = "T", identifiers = "calibre:99\nurn:uuid:abc" },
            doc_path = "/books/t.epub",
        }))
        assert.are.same({ "abc" }, first.identifiers)
        assert.are.same({ "abc" }, second.identifiers)
    end)
end)

describe("SyncConfig:getMetaHash", function()
    it("prefers the library store's synced meta_hash over local computation", function()
        -- The value stamped when the book entered the fleet is authoritative
        -- (Readest never recomputes it after import — the PDF filename salt
        -- is unrecoverable). A pulled row must beat anything computed here.
        local ui = fakeUI({
            doc_props = { title = "Dune" },
            doc_path = "/books/dune.pdf",
            checksum = "b1",
        })
        local store = fakeStore({ b1 = { meta_hash = "cloud-stamped" } })
        assert.are.equal("cloud-stamped", SyncConfig:getMetaHash(ui, store))
        -- Cached so annotation flows reading meta_hash_v1 directly agree.
        assert.are.equal("cloud-stamped", ui._values.readest_sync.meta_hash_v1)
    end)

    it("replaces a stale locally-computed cache with the synced value", function()
        local ui = fakeUI({
            doc_props = { title = "Dune" },
            doc_path = "/books/dune.pdf",
            checksum = "b1",
            readest_sync = { meta_hash_v1 = "old-local" },
        })
        local store = fakeStore({ b1 = { meta_hash = "cloud-stamped" } })
        assert.are.equal("cloud-stamped", SyncConfig:getMetaHash(ui, store))
        assert.are.equal("cloud-stamped", ui._values.readest_sync.meta_hash_v1)
    end)

    it("falls back to the cached hash when the store has no row", function()
        local ui = fakeUI({
            doc_props = { title = "Dune" },
            doc_path = "/books/dune.pdf",
            checksum = "b1",
            readest_sync = { meta_hash_v1 = "cached" },
        })
        assert.are.equal("cached", SyncConfig:getMetaHash(ui, fakeStore({})))
    end)

    it("computes and caches when neither store nor cache has a value", function()
        local ui = fakeUI({
            doc_props = { title = "Dune" },
            doc_path = "/books/dune.epub",
            checksum = "b1",
        })
        assert.are.equal(sha2.md5("Dune||"), SyncConfig:getMetaHash(ui, fakeStore({})))
        assert.are.equal(sha2.md5("Dune||"), ui._values.readest_sync.meta_hash_v1)
    end)

    it("ignores an empty meta_hash on the store row", function()
        local ui = fakeUI({
            doc_props = { title = "Dune" },
            doc_path = "/books/dune.epub",
            checksum = "b1",
        })
        local store = fakeStore({ b1 = { meta_hash = "" } })
        assert.are.equal(sha2.md5("Dune||"), SyncConfig:getMetaHash(ui, store))
    end)
end)

describe("SyncConfig delayed responses", function()
    it("ignores a reading-position response after closing the document", function()
        local ui = fakeUI()
        ui.document = {}
        local response
        local client = {pullChanges = function(_, _, cb) response = cb end}
        SyncConfig:pull(ui, {}, client, "book", "meta", false)
        ui.document = nil
        response(true, {configs = {}})
        assert.is_nil(ui._values.readest_sync)
    end)
end)

describe("SyncConfig progress conflicts", function()
    local ui, events, page
    before_each(function()
        require("spec.koreader_stubs").reset()
        ui = fakeUI({ checksum = "book", readest_sync = { meta_hash_v1 = "meta" } })
        events, page = {}, 50
        ui.document = { info = { has_pages = true }, getPageCount = function() return 100 end }
        ui.getCurrentPage = function() return page end
        ui.link = { addCurrentLocationToStack = function() end }
        ui.handleEvent = function(_, event) events[#events + 1] = event end
    end)
    it("moves a paged document backward only on an explicit pull", function()
        assert.is_true(SyncConfig:applyBookConfig(ui, { progress = "[ 20, 100 ]" }, false))
        assert.are.equal(0, #events)
        assert.is_true(SyncConfig:applyBookConfig(ui, { progress = "[ 20, 100 ]" }, true))
        assert.are.equal(1, #events)
    end)
    it("moves an EPUB backward only on an explicit pull and catches invalid XPointers", function()
        ui.document.info.has_pages = false
        ui.rolling = { getLastProgress = function() return "/body/current" end }
        ui.document.compareXPointers = function(_, _, pointer)
            if pointer == "/invalid" then error("invalid pointer") end
            return -1
        end
        assert.is_true(SyncConfig:applyBookConfig(ui, { xpointer = "/body/earlier" }, false))
        assert.are.equal(0, #events)
        assert.is_true(SyncConfig:applyBookConfig(ui, { xpointer = "/body/earlier" }, true))
        assert.are.equal(1, #events)
        assert.is_false(SyncConfig:applyBookConfig(ui, { xpointer = "/invalid" }, true))
    end)
    it("does not jump back to a parent node when an explicit pull trims the XPointer", function()
        ui.document.info.has_pages = false
        ui.rolling = { getLastProgress = function() return "/body/DocFragment[5]/body/p[30]" end }
        -- Only the chapter resolves; crengine orders a parent before its children.
        ui.document.compareXPointers = function(_, _, pointer)
            if pointer ~= "/body/DocFragment[5]" then return nil end
            return -1
        end
        assert.is_true(SyncConfig:applyBookConfig(ui,
            { xpointer = "/body/DocFragment[5]/body/p[99]/text().4" }, true))
        assert.are.equal(0, #events)
    end)
    it("reports a position whose chapter is missing instead of falling back to /body", function()
        ui.document.info.has_pages = false
        ui.rolling = { getLastProgress = function() return "/body/DocFragment[7]/body/p[80]" end }
        -- The document root resolves in any book, so it locates nothing.
        ui.document.compareXPointers = function(_, _, pointer)
            if pointer ~= "/body" then return nil end
            return -1
        end
        local xpointer = "/body/DocFragment[999]/body/div/p[5]/text().0"
        assert.is_false(SyncConfig:applyBookConfig(ui, { xpointer = xpointer }, true))
        assert.is_false(SyncConfig:applyBookConfig(ui, { xpointer = xpointer }, false))
        assert.are.equal(0, #events)
    end)
    it("rejects out-of-range positions and missing reflowable xpointers", function()
        assert.is_false(SyncConfig:applyBookConfig(ui, { progress = "[200,100]" }))
        ui.document.info.has_pages = false
        assert.is_false(SyncConfig:applyBookConfig(ui, { xpointer = "" }))
        assert.are.equal(0, #events)
    end)
    it("does not apply an automatic response after the user turns a page", function()
        local pending
        SyncConfig:pull(ui, {}, { pullChanges = function(_, _, cb) pending = cb end }, "book", "meta", false)
        page = 51
        pending(true, { configs = { { progress = "[80,100]" } } })
        assert.are.equal(0, #events)
    end)
    local function useReflowable()
        ui.document.info.has_pages = false
        local pointer = "/body/current"
        ui.rolling = { getLastProgress = function() return pointer end }
        ui.document.compareXPointers = function(_, a, b)
            if a == b or (a == "/body/current" and b == "/body/current-equivalent") then return 0 end
            return 1
        end
        return function(value) pointer = value end
    end
    local function pullResponse(interactive)
        local pending
        SyncConfig:pull(ui, {}, { pullChanges = function(_, _, cb) pending = cb end }, "book", "meta", interactive)
        return function() pending(true, { configs = { { xpointer = "/body/remote" } } }) end
    end
    it("applies automatic EPUB pulls after reflow changes the page number", function()
        useReflowable()
        local receive = pullResponse(false)
        page = 42 -- rotation or a font change, with the logical position unchanged
        receive()
        assert.are.equal(1, #events)
        assert.are.equal("GotoXPointer", events[1].name)
    end)
    it("drops automatic EPUB pulls after navigation even within the same page", function()
        local setPointer = useReflowable()
        local receive = pullResponse(false)
        setPointer("/body/later") -- scrolling need not change the page number
        receive()
        assert.are.equal(0, #events)
    end)
    it("accepts equivalent logical positions after an EPUB layout change", function()
        local setPointer = useReflowable()
        local receive = pullResponse(false)
        page = 60
        setPointer("/body/current-equivalent")
        receive()
        assert.are.equal(1, #events)
    end)
    it("allows a pull during initial reflow before the first XPointer is established", function()
        local setPointer = useReflowable()
        setPointer(nil)
        local receive = pullResponse(false)
        page = 42
        setPointer("/body/current")
        receive()
        assert.are.equal(1, #events)
    end)
    it("honors a forward explicit pull even if the user navigates during the request", function()
        local setPointer = useReflowable()
        local receive = pullResponse(true)
        setPointer("/body/later")
        receive()
        assert.are.equal(1, #events)
    end)
    it("suppresses pull and push failure toasts when authentication owns the prompt", function()
        local stubs = require("spec.koreader_stubs")
        local rejected = { error = "authentication required", auth_required = true }
        local client = {
            pullChanges = function(_, _, cb) cb(false, rejected, 401) end,
            pushChanges = function(_, _, cb) cb(false, rejected, 401) end,
        }
        local done
        SyncConfig:pull(ui, {}, client, "book", "meta", true)
        assert.are.equal(1, #stubs.UIManager._shown) -- pulling notice only
        SyncConfig:push(ui, {}, client, true, 0, function(ok) done = ok end)
        assert.are.equal(2, #stubs.UIManager._shown) -- pushing notice only
        assert.is_false(done)
    end)
    it("respects a competing device's winning position without scheduling a retry", function()
        for _, remote_offset in ipairs({ 0, 1, 3600000 }) do
            local count, result = 0, nil
            local client = { pushChanges = function(_, payload, cb)
                count = count + 1
                cb(true, { configs = { { updated_at = payload.configs[1].updatedAt + remote_offset,
                    progress = "[80,100]" } } })
            end }
            SyncConfig:push(ui, {}, client, true, 0, function(ok) result = ok end)
            assert.are.equal(1, count)
            assert.is_true(result)
            assert.is_true(SyncConfig:getCurrentBookConfig(ui).updatedAt < (os.time() + 1) * 1000)
        end
    end)
    it("does not force a re-push for cosmetically different EPUB xpointers", function()
        local count = 0
        ui.document.info.has_pages = false
        ui.rolling = { getLastProgress = function() return "/body/p[1]/text().0" end }
        local client = { pushChanges = function(_, payload, cb)
            count = count + 1
            cb(true, { configs = { { updated_at = payload.configs[1].updatedAt,
                xpointer = "/body/p/text().0" } } })
        end }
        SyncConfig:push(ui, {}, client, false, 0)
        assert.are.equal(1, count)
    end)
    it("does not inherit a future server clock on pull", function()
        local future = (os.time() + 31536000) * 1000
        local client = { pullChanges = function(_, _, cb)
            cb(true, { configs = { { updated_at = future, progress = "[50,100]" } } })
        end }
        SyncConfig:pull(ui, {}, client, "book", "meta", false)
        assert.is_nil(ui._values.readest_sync.config_clock)
        assert.are.equal(os.time() * 1000, SyncConfig:getCurrentBookConfig(ui).updatedAt)
    end)
    it("discards persisted future clocks and recovers after a device clock correction", function()
        ui._values.readest_sync.config_clock = (os.time() + 31536000) * 1000
        local stamps = {}
        local client = { pushChanges = function(_, payload, cb)
            stamps[#stamps + 1] = payload.configs[1].updatedAt
            cb(true, {})
        end }
        local original_time, now = os.time, os.time()
        os.time = function() return now end
        local ok, err = pcall(function()
            SyncConfig:push(ui, {}, client, false, 0)
            assert.are.equal(now * 1000, stamps[1])
            SyncConfig:push(ui, {}, client, false, 0)
            assert.are.equal(stamps[1] + 1, stamps[2])
            now = now - 3600
            SyncConfig:push(ui, {}, client, false, 0)
            assert.are.equal(now * 1000, stamps[3])
            assert.are.equal(stamps[3], ui._values.readest_sync.config_clock)
        end)
        os.time = original_time
        assert.is_true(ok, err)
    end)
    it("bounds the same-second clock instead of letting rapid pushes drift indefinitely", function()
        ui._values.readest_sync.config_clock = os.time() * 1000 + 1000
        assert.are.equal(os.time() * 1000, SyncConfig:getCurrentBookConfig(ui).updatedAt)
    end)
    it("builds the payload with the library hash without pre-staging identifiers", function()
        ui._values.readest_sync.meta_hash_v1 = "old-local"
        local store = fakeStore({ book = { meta_hash = "cloud-stamped" } })
        local config = SyncConfig:getCurrentBookConfig(ui, store)
        assert.are.equal("cloud-stamped", config.metaHash)
        ui._values.readest_sync.meta_hash_v1 = "old-local-again"
        SyncConfig:push(ui, {}, { pushChanges = function(_, payload, cb)
            assert.are.equal("cloud-stamped", payload.configs[1].metaHash)
            cb(true, {})
        end }, false, 0, nil, store)
        assert.are.equal("cloud-stamped", ui._values.readest_sync.meta_hash_v1)
    end)
    it("does not retry an older in-flight position over a newer push", function()
        local callbacks, count = {}, 0
        local client = { pushChanges = function(_, _, cb) count = count + 1; callbacks[count] = cb end }
        SyncConfig:push(ui, {}, client, false, 0)
        page = 60
        SyncConfig:push(ui, {}, client, false, 0)
        callbacks[1](true, { configs = { { updated_at = (os.time() + 3600) * 1000, progress = "[70,100]" } } })
        assert.are.equal(2, count)
    end)
    it("writes a completed push to its original book after the UI changes books", function()
        local pending, settings = nil, ui.doc_settings
        SyncConfig:push(ui, {}, { pushChanges = function(_, _, cb) pending = cb end }, false, 0)
        ui.doc_settings = fakeUI().doc_settings
        pending(true, {})
        assert.truthy(settings:readSetting("readest_sync").last_synced_at_config)
        assert.is_nil(ui.doc_settings:readSetting("readest_sync"))
    end)
end)

-- Fork: in WebDAV mode a position's clock is the last real page turn
-- (`progress_clock`), not the time of the push. Closing a book that was opened
-- but not read pushed its old position with a fresh clock, which beat the
-- position another device had reached since.
describe("SyncConfig position clock (WebDAV)", function()
    local ui, events
    before_each(function()
        require("spec.koreader_stubs").reset()
        SyncConfig.quiet_until = nil
        ui = fakeUI({ checksum = "book", readest_sync = { meta_hash_v1 = "meta" } })
        events = {}
        ui.document = { info = { has_pages = true }, getPageCount = function() return 100 end }
        ui.getCurrentPage = function() return 50 end
        ui.link = { addCurrentLocationToStack = function() end }
        ui.handleEvent = function(_, event) events[#events + 1] = event end
    end)
    local function push(client, interactive)
        local sent
        client.pushChanges = function(_, payload, cb)
            sent = payload.configs[1]
            cb(true, {})
        end
        SyncConfig:push(ui, {}, client, interactive or false, 0)
        return sent
    end

    it("sends the last page turn as the position clock, not the time of the push", function()
        ui._values.readest_sync.progress_clock = 5000
        assert.are.equal(5000, push({ uses_position_clock = true }).updatedAt)
    end)
    it("sends a zero clock for a book whose page was never turned", function()
        assert.are.equal(0, push({ uses_position_clock = true }).updatedAt)
    end)
    it("leaves the Readest Cloud clock alone", function()
        ui._values.readest_sync.progress_clock = 5000
        assert.are.equal(os.time() * 1000, push({}).updatedAt)
    end)
    it("sends this device's name in WebDAV mode, the one the reader set or a default", function()
        assert.are.equal("KOReader", push({ uses_position_clock = true }).deviceName)
        local sent
        SyncConfig:push(ui, { webdav_device_name = "Bedroom" }, {
            uses_position_clock = true,
            pushChanges = function(_, payload, cb) sent = payload.configs[1]; cb(true, {}) end,
        }, false, 0)
        assert.are.equal("Bedroom", sent.deviceName)
        assert.is_nil(push({}).deviceName)
    end)
    it("sends the furthest place read with the position, and only in WebDAV mode", function()
        local furthest = { epoch = 0, fraction = 0.6, reachedAt = 1, xpointer = "/body/f" }
        ui._values.readest_sync.furthest = furthest
        assert.same(furthest, push({ uses_position_clock = true }).furthest)
        assert.is_nil(push({}).furthest)
    end)
    it("takes a larger furthest place read from a pull without moving the reader", function()
        ui._values.readest_sync.furthest = { epoch = 0, fraction = 0.3, reachedAt = 1 }
        local client = { pullChanges = function(_, _, cb)
            cb(true, { configs = { { progress = "[ 50, 100 ]", updatedAt = 1,
                furthest = { epoch = 0, fraction = 0.8, reachedAt = 2, xpointer = "/body/far" } } } })
        end }
        SyncConfig:pull(ui, {}, client, "book", "meta", false)
        assert.are.equal(0.8, ui._values.readest_sync.furthest.fraction)
        assert.are.equal("/body/far", ui._values.readest_sync.furthest.xpointer)
    end)
    it("keeps its own furthest place read when the pulled one is shorter", function()
        ui._values.readest_sync.furthest = { epoch = 0, fraction = 0.8, reachedAt = 1 }
        local client = { pullChanges = function(_, _, cb)
            cb(true, { configs = { { progress = "[ 50, 100 ]", updatedAt = 1,
                furthest = { epoch = 0, fraction = 0.3, reachedAt = 2 } } } })
        end }
        SyncConfig:pull(ui, {}, client, "book", "meta", false)
        assert.are.equal(0.8, ui._values.readest_sync.furthest.fraction)
    end)
    it("makes an explicit push the newest position", function()
        ui._values.readest_sync.progress_clock = 5000
        local sent = push({ uses_position_clock = true }, true)
        assert.are.equal(os.time() * 1000, sent.updatedAt)
        assert.are.equal(os.time() * 1000, ui._values.readest_sync.progress_clock)
    end)
    it("marks the view as moving by a pulled position, so that move is not a page turn", function()
        assert.is_true(SyncConfig:applyBookConfig(ui, { progress = "[ 80, 100 ]" }, false))
        assert.is_true(SyncConfig.quiet_until >= os.time())
    end)
end)

-- Fork: a pulled position that would surprise the reader is offered as a
-- choice. A small step forward still applies quietly.
describe("SyncConfig pull choice (WebDAV)", function()
    local stubs = require("spec.koreader_stubs")
    -- Other specs register their own ui/event and ffi/util stubs, and a module
    -- keeps the ones it was first loaded with. Load a fresh copy against stubs
    -- that keep event arguments and fill in %1, %2, ... like KOReader.
    local Fresh, saved = nil, {}
    local names = { "ui/event", "ffi/util", "readest_syncconfig" }
    setup(function()
        for _, name in ipairs(names) do saved[name] = package.loaded[name] end
        package.loaded["ui/event"] = {
            new = function(_, name, ...) return { name = name, args = { ... } } end,
        }
        package.loaded["ffi/util"] = {
            template = function(str, ...)
                local args = { ... }
                return (str:gsub("%%(%d+)", function(n)
                    local value = args[tonumber(n)]
                    return value ~= nil and tostring(value) or nil
                end))
            end,
        }
        package.loaded["readest_syncconfig"] = nil
        Fresh = require("readest_syncconfig")
    end)
    teardown(function()
        for _, name in ipairs(names) do package.loaded[name] = saved[name] end
    end)
    local ui, events, client, actions, went_to_furthest
    local function pulled(progress, over)
        local config = { progress = progress, updatedAt = 700, deviceName = "Phone" }
        for k, v in pairs(over or {}) do config[k] = v end
        return config
    end
    local function pull(config, interactive)
        client = { uses_position_clock = true, pullChanges = function(_, _, cb)
            cb(true, { configs = { config } })
        end }
        Fresh:pull(ui, {}, client, "book", "meta", interactive or false, actions)
    end
    local function dialog() return stubs.UIManager._shown[#stubs.UIManager._shown] end
    local function button(prefix)
        for _, row in ipairs(dialog().buttons or {}) do
            for _, b in ipairs(row) do
                if b.text:sub(1, #prefix) == prefix then return b end
            end
        end
    end
    before_each(function()
        stubs.reset()
        Fresh.quiet_until = nil
        ui = fakeUI({ checksum = "book", readest_sync = { meta_hash_v1 = "meta" } })
        events, went_to_furthest = {}, false
        ui.document = { info = { has_pages = true }, getPageCount = function() return 100 end }
        ui.getCurrentPage = function() return 50 end
        ui.link = { addCurrentLocationToStack = function() end }
        ui.handleEvent = function(_, event) events[#events + 1] = event end
        actions = { goToFurthest = function() went_to_furthest = true end }
    end)

    it("applies a small step forward without asking", function()
        pull(pulled("[ 52, 100 ]"))
        assert.are.equal("GotoPage", events[1].name)
        assert.is_nil(button("Stay here"))
    end)
    it("holds a long jump and shows the choice with the device name and both places", function()
        pull(pulled("[ 80, 100 ]"))
        assert.are.equal(0, #events)
        assert.truthy(dialog().title:find("50%%"))
        assert.truthy(dialog().title:find("80%%"))
        assert.truthy(dialog().title:find("Phone"))
        assert.truthy(button("Sync to Phone"))
        assert.truthy(button("Stay here"))
    end)
    it("holds a move backward", function()
        pull(pulled("[ 20, 100 ]"))
        assert.are.equal(0, #events)
        assert.truthy(button("Stay here"))
    end)
    it("moves the reader when they choose the other device", function()
        pull(pulled("[ 80, 100 ]"))
        button("Sync to Phone").callback()
        assert.are.equal("GotoPage", events[1].name)
        assert.are.equal(80, events[1].args[1])
    end)
    it("remembers staying for that remote position only", function()
        pull(pulled("[ 80, 100 ]"))
        button("Stay here").callback()
        assert.are.equal(700, ui._values.readest_sync.declined_remote_clock)
        stubs.UIManager._shown = {}
        pull(pulled("[ 80, 100 ]"))
        assert.are.equal(0, #stubs.UIManager._shown)
        assert.are.equal(0, #events)
        pull(pulled("[ 80, 100 ]", { updatedAt = 900 }))
        assert.truthy(button("Stay here"))
    end)
    it("goes to the furthest page read on request, and counts that as an answer", function()
        ui._values.readest_sync.furthest = { epoch = 0, fraction = 0.95, reachedAt = 1 }
        pull(pulled("[ 80, 100 ]"))
        button("Go to furthest page read").callback()
        assert.is_true(went_to_furthest)
        assert.are.equal(700, ui._values.readest_sync.declined_remote_clock)
    end)
    it("leaves out the furthest choice when none is recorded", function()
        pull(pulled("[ 80, 100 ]"))
        assert.is_nil(button("Go to furthest page read"))
    end)
    it("treats closing the choice as staying", function()
        pull(pulled("[ 80, 100 ]"))
        dialog().tap_close_callback()
        assert.are.equal(700, ui._values.readest_sync.declined_remote_clock)
    end)
    it("does not interrupt a reader who turned the page while the pull ran", function()
        client = { uses_position_clock = true, pullChanges = function(_, _, cb)
            ui.getCurrentPage = function() return 51 end
            cb(true, { configs = { pulled("[ 80, 100 ]") } })
        end }
        Fresh:pull(ui, {}, client, "book", "meta", false, actions)
        assert.are.equal(0, #events)
        assert.is_nil(dialog() and dialog().buttons)
    end)
    it("keeps Readest Cloud behaviour unchanged", function()
        client = { pullChanges = function(_, _, cb)
            cb(true, { configs = { pulled("[ 80, 100 ]") } })
        end }
        Fresh:pull(ui, {}, client, "book", "meta", true, actions)
        assert.are.equal(80, events[1].args[1])
    end)
end)
