-- main_furthest_spec.lua
-- Fork: the furthest place read. A place counts only after the reader stays on
-- it for the dwell time and got there by turning pages, so jumping to the end
-- from the table of contents can't set it.

require("spec_helper")
local stubs = require("spec.koreader_stubs")
local ReadestSync = require("main")
local SyncConfig = require("readest_syncconfig")
local Furthest = require("readest_furthest")

describe("ReadestSync furthest page read (WebDAV)", function()
    local original_time, now, state, page, plugin, events
    local TOTAL = 100

    local function furthestTasks()
        local n = 0
        for _, task in ipairs(stubs.UIManager._scheduled) do
            if task.delay == Furthest.DWELL_SECONDS then n = n + 1 end
        end
        return n
    end

    before_each(function()
        stubs.reset()
        original_time, now, page, events = os.time, 1000, 40, {}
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
                document = {
                    info = { has_pages = false },
                    getPageCount = function() return TOTAL end,
                    compareXPointers = function() return 0 end,
                },
                rolling = { getLastProgress = function() return "/body/p[" .. page .. "]" end },
                getCurrentPage = function() return page end,
                link = { addCurrentLocationToStack = function() end },
                handleEvent = function(_, event) events[#events + 1] = event end,
                doc_settings = {
                    readSetting = function(_, key) if key == "readest_sync" then return state end end,
                    saveSetting = function(_, key, value) if key == "readest_sync" then state = value end end,
                },
            },
            onDispatcherRegisterReaderActions = function() end,
        }, { __index = ReadestSync })
    end)
    after_each(function() os.time = original_time end)

    local function open(furthest)
        state.furthest = furthest
        plugin:onReaderReady()
        stubs.UIManager._scheduled = {} -- the bootstrap timer is tested on its own
        now = now + 10 -- the book settles
    end
    local function turnTo(new_page)
        page = new_page
        plugin:onPageUpdate(new_page)
    end
    local startFurthest = { epoch = 0, fraction = 0.4, reachedAt = 1 }

    it("a page turned forward and read for the dwell time becomes the furthest", function()
        open(startFurthest)
        turnTo(41)
        assert.are.equal(1, furthestTasks())
        stubs.UIManager:drain()
        assert.are.equal(0.41, state.furthest.fraction)
        assert.same({ 41, TOTAL }, state.furthest.progress)
        assert.are.equal("/body/p[41]", state.furthest.xpointer)
        assert.are.equal(0, state.furthest.epoch)
    end)
    it("counts only the page read long enough, not the ones turned past", function()
        open(startFurthest)
        turnTo(41)
        turnTo(42)
        assert.are.equal(1, furthestTasks())
        stubs.UIManager:drain()
        assert.are.equal(0.42, state.furthest.fraction)
    end)
    it("does not count a jump forward, as from the table of contents", function()
        open(startFurthest)
        turnTo(95)
        assert.are.equal(0, furthestTasks())
    end)
    it("does not count reading earlier pages, and never lowers the furthest", function()
        open(startFurthest)
        turnTo(39)
        assert.are.equal(0, furthestTasks())
        assert.are.equal(0.4, state.furthest.fraction)
    end)
    it("does not count the move that applies a pulled position", function()
        open(startFurthest)
        SyncConfig.quiet_until = now + 3
        turnTo(41)
        assert.are.equal(0, furthestTasks())
    end)
    it("takes the place it opens at once it is read, when nothing is recorded yet", function()
        plugin:onReaderReady()
        assert.are.equal(1, furthestTasks())
        stubs.UIManager:drain()
        assert.are.equal(0.4, state.furthest.fraction)
    end)
    it("records nothing outside WebDAV mode", function()
        plugin.settings.webdav_enabled = false
        open(startFurthest)
        turnTo(41)
        assert.are.equal(0, furthestTasks())
    end)

    describe("goToFurthest", function()
        it("goes to its XPointer", function()
            state.furthest = { epoch = 0, fraction = 0.7, reachedAt = 1, xpointer = "/body/far" }
            plugin:goToFurthest()
            assert.are.equal("GotoXPointer", events[1].name)
            assert.are.equal("/body/far", events[1].args[1])
        end)
        it("goes by fraction when the record has no usable XPointer", function()
            state.furthest = { epoch = 0, fraction = 0.7, reachedAt = 1 }
            plugin:goToFurthest()
            assert.are.equal("GotoPage", events[1].name)
            assert.are.equal(70, events[1].args[1])
        end)
        it("falls back to the fraction when the XPointer does not resolve", function()
            plugin.ui.document.compareXPointers = function() error("not in this copy") end
            state.furthest = { epoch = 0, fraction = 0.7, reachedAt = 1, xpointer = "/body/other" }
            plugin:goToFurthest()
            assert.are.equal("GotoPage", events[1].name)
        end)
        it("says so when nothing is recorded yet", function()
            plugin:goToFurthest()
            assert.are.equal(0, #events)
            assert.are.equal(1, #stubs.UIManager._shown)
        end)
    end)

    describe("device name", function()
        before_each(function()
            G_reader_settings = { saveSetting = function() end }
        end)
        it("is the model unless the reader renames it", function()
            assert.are.equal(require("device").model or "KOReader", plugin:deviceName())
            plugin:setDeviceName("  Bedroom  ")
            assert.are.equal("Bedroom", plugin.settings.webdav_device_name)
            assert.are.equal("Bedroom", plugin:deviceName())
        end)
        it("goes back to the default when cleared", function()
            plugin:setDeviceName("Bedroom")
            plugin:setDeviceName("   ")
            assert.is_nil(plugin.settings.webdav_device_name)
        end)
    end)

    describe("resetFurthest", function()
        it("makes the current place the furthest, beating a larger earlier one", function()
            state.furthest = { epoch = 0, fraction = 0.9, reachedAt = 1 }
            plugin:resetFurthest()
            assert.are.equal(0.4, state.furthest.fraction)
            assert.is_true(state.furthest.epoch > 0)
            local merged = Furthest.merge({ epoch = 0, fraction = 0.9, reachedAt = 1 }, state.furthest)
            assert.are.equal(0.4, merged.fraction)
        end)
    end)
end)
