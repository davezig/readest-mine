-- Fork: when a pulled position needs the reader's say, and the names used to
-- say whose position it is. The same rules as
-- apps/readest-app/src/services/sync/file/conflict.ts.
--
-- A small step forward is what normal syncing looks like and is applied
-- quietly. A move backward, a long jump forward, or a book still at its start
-- while another device is far ahead is asked about instead, so sync never
-- silently drags the reader somewhere surprising.

local SyncChoice = {}

-- The largest forward move, as a fraction of the book, applied without asking.
SyncChoice.ASK_DISTANCE = 0.03

-- Below this a book counts as not started, whatever its exact page.
local AT_START = 0.01

function SyncChoice.needs_choice(here, there)
    if there == nil then return false end
    here = here or 0
    if there == here then return false end
    if there < here then return true end
    if here < AT_START and there > AT_START then return true end
    return there - here > SyncChoice.ASK_DISTANCE + 1e-9
end

-- The place a synced progress value stands for, 0..1: "[ 50, 100 ]" or { 50, 100 }.
function SyncChoice.fraction_of(progress)
    local page, total
    if type(progress) == "table" then
        page, total = tonumber(progress[1]), tonumber(progress[2])
    elseif type(progress) == "string" then
        page, total = progress:match("^%[%s*(%d+)%s*,%s*(%d+)%s*%]$")
        page, total = tonumber(page), tonumber(total)
    end
    if not (page and total and total > 0) then return nil end
    return page / total
end

local function trimmed(value)
    if type(value) ~= "string" then return nil end
    value = value:match("^%s*(.-)%s*$")
    return value ~= "" and value or nil
end

-- A device with no name set is called by its model.
function SyncChoice.default_device_name(model)
    return trimmed(model) or "KOReader"
end

function SyncChoice.device_name(settings, model)
    return trimmed(settings and settings.webdav_device_name) or SyncChoice.default_device_name(model)
end

-- The other device's name for display, or `fallback` when it never sent one.
function SyncChoice.label(name, fallback)
    return trimmed(name) or fallback
end

return SyncChoice
