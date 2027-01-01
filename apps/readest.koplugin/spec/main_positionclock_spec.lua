-- main_positionclock_spec.lua
-- Fork: in WebDAV mode the plugin stamps `progress_clock` only on a real page
-- turn: not while the book is still opening, not for the move that applies a
-- pulled position, and not when the page did not change.

require("spec_helper")
local stubs = require("spec.koreader_stubs")
local ReadestSync = require("main")
local SyncConfig = require("readest_syncconfig")

describe("ReadestSync page turns (WebDAV position clock)", function()
    local original_time, now, state, page, plugin
    before_each(function()
        stubs.reset()
        original_time, now, page = os.time, 1000, 1
        os.time = function() return now end
        SyncConfig.quiet_until = nil
        state = {}
        plugin = setmetatable({
            settings = {
                auto_sync = false,
                webdav_enabled = true,
                webdav_url = "https://dav.example",
                localsend_enabled = false,
            },
            ui = {
                bookmark = {},
                document = { info = { has_pages = true } },
                getCurrentPage = function() return page end,
                doc_settings = {
                    readSetting = function(_, key) if key == "readest_sync" then return state end end,
                    saveSetting = function(_, key, value) if key == "readest_sync" then state = value end end,
                },
            },
            onDispatcherRegisterReaderActions = function() end,
        }, { __index = ReadestSync })
    end)
    after_each(function() os.time = original_time end)

    local function turnTo(new_page)
        page = new_page
        plugin:onPageUpdate(new_page)
    end

    it("does not stamp a page update before the reader is ready", function()
        turnTo(2)
        assert.is_nil(state.progress_clock)
    end)
    it("does not stamp the view settling right after the reader is ready", function()
        plugin:onReaderReady()
        now = now + 1
        turnTo(2)
        assert.is_nil(state.progress_clock)
    end)
    it("stamps a page turned after the book has settled", function()
        plugin:onReaderReady()
        now = now + 10
        turnTo(2)
        assert.are.equal(now * 1000, state.progress_clock)
    end)
    it("does not stamp a page update that did not change the page", function()
        plugin:onReaderReady()
        now = now + 10
        turnTo(1)
        assert.is_nil(state.progress_clock)
    end)
    it("does not stamp the move that applies a pulled position", function()
        plugin:onReaderReady()
        now = now + 10
        SyncConfig.quiet_until = now + 3
        turnTo(80)
        assert.is_nil(state.progress_clock)
    end)
    it("does not stamp outside WebDAV mode", function()
        plugin.settings.webdav_enabled = false
        plugin:onReaderReady()
        now = now + 10
        turnTo(2)
        assert.is_nil(state.progress_clock)
    end)
end)
