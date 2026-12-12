-- Fork: a stand-in for ReadestSyncClient that syncs reading progress over
-- WebDAV (readest_webdav.lua) instead of Readest Cloud. It answers the two
-- calls readest_syncconfig.lua makes, pushChanges and pullChanges, with the
-- same response shapes, so the plugin's existing rules (automatic pulls only
-- move forward, a pull never moves a reader who has turned the page, ...)
-- apply unchanged.
--
-- Only reading progress goes over WebDAV. Notes and statistics calls succeed
-- without doing anything, so nothing is sent to Readest Cloud for them.
--
-- The requests run in a worker process, like ReadestSyncClient's: luasocket
-- blocks, and the reader must not freeze on a slow network.

local UIManager = require("ui/uimanager")
local logger = require("logger")
local WebDav = require("readest_webdav")

local WebDavClient = {}
WebDavClient.__index = WebDavClient

-- Pointers already published this run, by "<bookHash>:<fingerprint>". A
-- book's fingerprint never changes, so one write per run is enough.
local pairs_written = {}

-- Device records already written this run, by book, position clock and place,
-- so a push cycle that turned no page costs no request.
local devices_written = {}

local response_seq = 0

-- opts: settings (the plugin settings), fingerprint (the open book's content
-- fingerprint or nil), run (optional; tests pass a synchronous runner).
function WebDavClient.new(opts)
    local self = setmetatable({}, WebDavClient)
    self.settings = opts.settings
    self.fingerprint = opts.fingerprint
    self.run = opts.run or WebDavClient.runInWorker
    -- readest_syncconfig.lua sends the last page turn as the position clock.
    self.uses_position_clock = true
    return self
end

function WebDavClient.fromSettings(settings)
    return WebDav.new({
        url = settings.webdav_url,
        username = settings.webdav_username,
        password = settings.webdav_password,
        root_path = settings.webdav_root_path,
    })
end

-- Run `task(dav)` in a child process and call `done(ok, result)` back in the
-- UI process. `result` must be plain JSON data.
function WebDavClient.runInWorker(settings, task, done)
    local FFIUtil = require("ffi/util")
    local json = require("json")
    local SyncClient = require("readest_syncclient")
    local settings_dir = require("datastorage"):getSettingsDir()
    response_seq = response_seq + 1
    local result_path = string.format("%s/readest_webdav_%d_%d.json",
        settings_dir, os.time(), response_seq)
    local created = io.open(result_path, "wb")
    if not created then done(false, { message = "cannot create sync response file" }); return end
    created:close()
    local pid = FFIUtil.runInSubProcess(function()
        pcall(function()
            local ok, res = pcall(function()
                SyncClient.useIPv4InWorker()
                return task(WebDavClient.fromSettings(settings))
            end)
            if not ok and type(res) ~= "table" then res = { message = tostring(res) } end
            local f = assert(io.open(result_path, "wb"))
            f:write(json.encode({ ok = ok, result = res }))
            f:close()
        end)
        local ffi = require("ffi")
        pcall(ffi.cdef, "void _exit(int status);")
        ffi.C._exit(0)
    end)
    if not pid then
        os.remove(result_path)
        done(false, { message = "cannot start sync worker" })
        return
    end
    -- A few requests, each bounded by socketutil's LARGE timeouts.
    local deadline = os.time() + 60
    local timed_out = false
    local poll
    poll = function()
        if not FFIUtil.isSubProcessDone(pid) then
            if not timed_out and os.time() >= deadline then
                timed_out = true
                FFIUtil.terminateSubProcess(pid)
            end
            UIManager:scheduleIn(0.1, poll)
            return
        end
        SyncClient.untrackWorker(pid)
        local f = io.open(result_path, "rb")
        local data = f and f:read("*a")
        if f then f:close() end
        os.remove(result_path)
        if timed_out then done(false, { message = "timeout" }); return end
        local ok, decoded = pcall(json.decode, data or "")
        if ok and type(decoded) == "table" and type(decoded.ok) == "boolean" then
            done(decoded.ok, decoded.result)
        else
            done(false, { message = "sync worker returned no response" })
        end
    end
    SyncClient.trackWorker(pid, poll)
    UIManager:scheduleIn(0.1, poll)
end

local function failure(result)
    result = type(result) == "table" and result or { message = tostring(result) }
    local message = result.message or "WebDAV sync failed"
    if result.auth then message = "WebDAV login failed" end
    return { error = message }, result.status
end

function WebDavClient:pullChanges(params, callback)
    if params.type ~= "configs" then
        -- Notes and statistics stay on this device in WebDAV mode.
        callback(true, { [params.type or "configs"] = {} }, 200)
        return
    end
    local fingerprint = self.fingerprint
    self.run(self.settings, function(dav)
        local config = dav:pullConfig(params.book, params.meta_hash, fingerprint)
        return { configs = { config } }
    end, function(ok, result)
        if ok then
            local configs = type(result) == "table" and result.configs or {}
            callback(true, { configs = type(configs) == "table" and configs or {} }, 200)
        else
            logger.warn("ReadestSync: WebDAV pull failed", result and result.message)
            callback(false, failure(result))
        end
    end)
end

function WebDavClient:pushChanges(changes, callback)
    local config = changes and changes.configs and changes.configs[1]
    if not config then
        callback(true, {}, 200)
        return
    end
    local settings = self.settings
    local fingerprint = self.fingerprint
    local pair_key = fingerprint and (config.bookHash .. ":" .. fingerprint)
    local write_pair = pair_key and not pairs_written[pair_key]
    local progress = type(config.progress) == "table" and config.progress or {}
    local device_key = table.concat({ config.bookHash, tostring(config.updatedAt),
        tostring(progress[1]), tostring(progress[2]) }, ":")
    local write_device = not devices_written[device_key]
    self.run(settings, function(dav)
        local outcome = dav:pushConfig(config.bookHash, config.metaHash, config,
            settings.webdav_device_id)
        local pair_ok = nil
        if write_pair then
            -- A missing pointer only delays pairing; it mustn't fail the push.
            pair_ok = pcall(dav.pushPairEntry, dav, config.bookHash, config.metaHash, fingerprint)
        end
        -- Same for this device's record, which feeds the Devices list.
        local device_ok = nil
        if write_device then
            local wrote, written = pcall(dav.pushDeviceRecord, dav, config.bookHash, config,
                settings.webdav_device_id)
            device_ok = wrote and written == true
        end
        return { outcome = outcome, pair_ok = pair_ok, device_ok = device_ok }
    end, function(ok, result)
        if ok then
            if write_pair and result and result.pair_ok then pairs_written[pair_key] = true end
            if write_device and result and result.device_ok then devices_written[device_key] = true end
            logger.info("ReadestSync: WebDAV push", result and result.outcome,
                "position clock", config.updatedAt)
            callback(true, result or {}, 200)
        else
            logger.warn("ReadestSync: WebDAV push failed", result and result.message)
            callback(false, failure(result))
        end
    end)
end

-- Fork: the devices reading this book, newest first (see WebDav:pullDevices).
function WebDavClient:listDevices(params, callback)
    local fingerprint = self.fingerprint
    self.run(self.settings, function(dav)
        return { devices = dav:pullDevices(params.book, params.meta_hash, fingerprint) }
    end, function(ok, result)
        if ok then
            callback(true, type(result) == "table" and result.devices or {})
        else
            logger.warn("ReadestSync: WebDAV device list failed", result and result.message)
            callback(false, failure(result))
        end
    end)
end

function WebDavClient:testConnection(callback)
    self.run(self.settings, function(dav)
        return { ok = dav:testConnection() }
    end, function(ok, result)
        if ok then callback(true) else callback(false, failure(result)) end
    end)
end

function WebDavClient._resetPairsWritten() pairs_written = {}; devices_written = {} end

return WebDavClient
