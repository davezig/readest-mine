-- main_devices_spec.lua
-- Fork: the Devices list, which shows who reads the open book over WebDAV and how
-- far along each one is.

require("spec_helper")
local stubs = require("spec.koreader_stubs")
local ReadestSync = require("main")
local WebDavClient = require("readest_webdavclient")

describe("ReadestSync Devices list (WebDAV)", function()
    local plugin, original_new, listed
    local function shown() return stubs.UIManager._shown[#stubs.UIManager._shown] end

    before_each(function()
        stubs.reset()
        listed = nil
        original_new = WebDavClient.new
        plugin = setmetatable({
            settings = { webdav_enabled = true, webdav_url = "https://dav.example", webdav_device_id = "me" },
            ui = {
                document = { info = { has_pages = true } },
                doc_settings = {
                    readSetting = function(_, key)
                        if key == "partial_md5_checksum" then return "book" end
                        if key == "readest_sync" then return { meta_hash_v1 = "meta" } end
                    end,
                    saveSetting = function() end,
                },
            },
        }, { __index = ReadestSync })
    end)
    after_each(function() WebDavClient.new = original_new end)

    local function withDevices(devices, ok)
        WebDavClient.new = function()
            return { listDevices = function(_, params, cb)
                listed = params
                cb(ok ~= false, ok ~= false and devices or { message = "offline" })
            end }
        end
    end

    it("shows each device with its percentage and when it last read, marking this one", function()
        local at = 1796847240 -- seconds
        withDevices({
            { deviceId = "k", deviceName = "Kindle", fraction = 0.724, positionAt = at * 1000 },
            { deviceId = "me", deviceName = "Bedroom", fraction = 0.3, positionAt = (at - 86400) * 1000 },
        })
        plugin:showDevices()
        local page = shown()
        assert.are.equal(2, #page.kv_pairs)
        assert.are.equal("Kindle", page.kv_pairs[1][1])
        assert.truthy(page.kv_pairs[1][2]:find("72%%"))
        assert.truthy(page.kv_pairs[1][2]:find(os.date("%Y-%m-%d %H:%M", at), 1, true))
        assert.truthy(page.kv_pairs[2][1]:find("Bedroom", 1, true))
        assert.truthy(page.kv_pairs[2][1]:find("This device", 1, true))
        assert.are.equal("book", listed.book)
        assert.are.equal("meta", listed.meta_hash)
    end)
    it("names a device that never sent a name", function()
        withDevices({ { deviceId = "x", fraction = 0.1, positionAt = 5000 } })
        plugin:showDevices()
        assert.are.equal("Unnamed device", shown().kv_pairs[1][1])
    end)
    it("says so when no device has reported", function()
        withDevices({})
        plugin:showDevices()
        assert.are.equal("No devices have reported yet", shown().text)
    end)
    it("says so when the list can't be read", function()
        withDevices(nil, false)
        plugin:showDevices()
        assert.are.equal("Could not load the devices", shown().text)
    end)
    it("does nothing outside WebDAV mode", function()
        plugin.settings.webdav_enabled = false
        plugin:showDevices()
        assert.are.equal(0, #stubs.UIManager._shown)
    end)
end)
