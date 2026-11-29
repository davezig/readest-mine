require("spec_helper")
local stubs = require("spec.koreader_stubs")
local CloudGuard = require("readest_cloudguard")

-- Fork: WebDAV mode. The WebDAV client answers readest_syncconfig's calls,
-- the cloud guard stops any Readest Cloud request, and the plugin routes
-- progress to WebDAV and nothing to Readest Cloud.

local WebDavClient = require("readest_webdavclient")

-- A runner that runs the task right away against a fake WebDav object.
local function runner(fake, calls)
    return function(_settings, task, done)
        calls.runs = (calls.runs or 0) + 1
        local ok, result = pcall(task, fake)
        done(ok, result)
    end
end

describe("WebDavClient", function()
    before_each(function() WebDavClient._resetPairsWritten() end)

    it("answers a config pull with the newest position", function()
        local calls = {}
        local fake = {
            pullConfig = function(_, book, meta, fp)
                calls.args = { book, meta, fp }
                return { xpointer = "/body/DocFragment[2]", updatedAt = 5 }
            end,
        }
        local client = WebDavClient.new({ settings = {}, fingerprint = "fp", run = runner(fake, calls) })
        local got
        client:pullChanges({ type = "configs", book = "b", meta_hash = "m" }, function(ok, body)
            got = { ok = ok, body = body }
        end)
        assert.is_true(got.ok)
        assert.are.equal("/body/DocFragment[2]", got.body.configs[1].xpointer)
        assert.same({ "b", "m", "fp" }, calls.args)
    end)

    it("answers an empty pull with no configs", function()
        local client = WebDavClient.new({ settings = {},
            run = runner({ pullConfig = function() return nil end }, {}) })
        local got
        client:pullChanges({ type = "configs" }, function(ok, body) got = { ok = ok, body = body } end)
        assert.is_true(got.ok)
        assert.are.equal(0, #got.body.configs)
    end)

    it("doesn't touch the network for notes or statistics", function()
        local calls = {}
        local client = WebDavClient.new({ settings = {}, run = runner({}, calls) })
        local ok_notes, ok_push
        client:pullChanges({ type = "notes" }, function(ok) ok_notes = ok end)
        client:pushChanges({ notes = { {} }, configs = {} }, function(ok) ok_push = ok end)
        assert.is_true(ok_notes)
        assert.is_true(ok_push)
        assert.is_nil(calls.runs)
    end)

    it("pushes the position and publishes the pointer once per run", function()
        local pushes, pointers = {}, 0
        local fake = {
            pushConfig = function(_, hash, meta, config, device)
                pushes[#pushes + 1] = { hash, meta, config.xpointer, device }
                return "written"
            end,
            pushPairEntry = function() pointers = pointers + 1 end,
        }
        local settings = { webdav_device_id = "kindle-1" }
        local client = WebDavClient.new({ settings = settings, fingerprint = "fp", run = runner(fake, {}) })
        local config = { bookHash = "b", metaHash = "m", xpointer = "/x", updatedAt = 1 }
        client:pushChanges({ configs = { config } }, function() end)
        client:pushChanges({ configs = { config } }, function() end)
        assert.same({ "b", "m", "/x", "kindle-1" }, pushes[1])
        assert.are.equal(2, #pushes)
        assert.are.equal(1, pointers)
    end)

    it("still succeeds when only the pointer write fails", function()
        local fake = {
            pushConfig = function() return "written" end,
            pushPairEntry = function() error({ status = 500 }) end,
        }
        local client = WebDavClient.new({ settings = {}, fingerprint = "fp", run = runner(fake, {}) })
        local ok
        client:pushChanges({ configs = { { bookHash = "b", metaHash = "m" } } }, function(o) ok = o end)
        assert.is_true(ok)
    end)

    it("reports a failed login", function()
        local fake = { pushConfig = function() error({ auth = true, status = 401 }, 0) end }
        local client = WebDavClient.new({ settings = {}, run = runner(fake, {}) })
        local got
        client:pushChanges({ configs = { { bookHash = "b" } } }, function(ok, body, status)
            got = { ok = ok, body = body, status = status }
        end)
        assert.is_false(got.ok)
        assert.are.equal("WebDAV login failed", got.body.error)
        assert.are.equal(401, got.status)
    end)
end)

describe("CloudGuard", function()
    after_each(function() CloudGuard.blocked = false end)

    local function spore()
        local client = { sent = 0, middlewares = 0 }
        function client:reset_middlewares() self.middlewares = 0 end
        function client:enable() self.middlewares = self.middlewares + 1 end
        function client:pushChanges(args) self.sent = self.sent + 1; return { status = 200, args = args } end
        return client
    end

    it("passes requests through while WebDAV is off", function()
        local raw = spore()
        local client = CloudGuard.wrap(raw)
        client:enable("Format.JSON")
        local res = client:pushChanges({ a = 1 })
        assert.are.equal(1, raw.sent)
        assert.are.equal(1, raw.middlewares)
        assert.are.equal(1, res.args.a)
    end)

    it("stops every request while WebDAV is on, but lets the client be configured", function()
        local raw = spore()
        local client = CloudGuard.wrap(raw)
        CloudGuard.blocked = true
        client:reset_middlewares()
        client:enable("Format.JSON")
        local ok, err = pcall(function() return client:pushChanges({}) end)
        assert.is_false(ok)
        assert.are.equal(CloudGuard.MESSAGE, err)
        assert.are.equal(0, raw.sent)
    end)
end)

describe("ReadestSync in WebDAV mode", function()
    local ReadestSync
    before_each(function()
        stubs.reset()
        -- syncannotations_spec swaps ffi/sha2's preload for one without
        -- base64_to_bin, which main.lua needs at load time.
        package.loaded["ffi/sha2"] = {
            md5 = function(s) return "md5:" .. s end,
            base64_to_bin = function(s) return s end,
        }
        -- Other specs replace the network manager's preload too.
        package.loaded["ui/network/manager"] = setmetatable({
            isOnline = function() return true end,
            isConnected = function() return true end,
        }, { __index = stubs.NetworkMgr })
        package.loaded["main"] = nil
        ReadestSync = require("main")
    end)

    local function makePlugin(settings)
        local plugin = setmetatable({ settings = settings, calls = {}, ui = {} }, { __index = ReadestSync })
        return plugin
    end

    local webdav = { webdav_enabled = true, webdav_url = "https://dav.example.com",
        auto_sync = true, access_token = "old-cloud-token", user_id = "u1" }

    it("is on only with a server address", function()
        assert.is_true(makePlugin(webdav):webdavOn())
        assert.is_false(makePlugin({ webdav_enabled = true, webdav_url = "" }):webdavOn())
        assert.is_false(makePlugin({ webdav_enabled = false, webdav_url = "https://x" }):webdavOn())
    end)

    it("never builds a Readest Cloud client, even when signed in", function()
        local plugin = makePlugin(webdav)
        assert.is_nil(plugin:ensureClient(false))
        assert.is_false(plugin:cloudOn())
        assert.is_true(plugin:syncOn())
    end)

    it("syncs progress through the WebDAV client", function()
        local plugin = makePlugin(webdav)
        local client = plugin:progressClient(false)
        assert.are.equal(WebDavClient.pullChanges, client.pullChanges)
    end)

    it("pushes only progress when a book closes", function()
        local plugin = makePlugin(webdav)
        for _, method in ipairs({ "pushBookConfig", "pushBookNotes", "pushBookStats", "pushOpenBook" }) do
            plugin[method] = function(self) table.insert(self.calls, method) end
        end
        plugin:onCloseDocument()
        assert.same({ "pushBookConfig" }, plugin.calls)
    end)

    it("turns off notes, statistics and library features", function()
        local plugin = makePlugin(webdav)
        assert.is_true(plugin:cloudOnlyFeatureOff(false))
        assert.is_false(makePlugin({ access_token = "t" }):cloudOnlyFeatureOff(false))
    end)

    it("leaves Readest Cloud mode as it was", function()
        local plugin = makePlugin({ access_token = "t", auto_sync = true })
        assert.is_true(plugin:cloudOn())
        assert.is_false(plugin:webdavOn())
    end)
end)
