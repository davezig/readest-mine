-- Fork: the furthest place read in a book, across devices.
-- The same rules as apps/readest-app/src/services/sync/file/furthest.ts.
--
-- A place becomes the furthest only after the reader stays on it for
-- DWELL_SECONDS, and only when they got there by turning pages (a step of at
-- most STEP_MAX of the book), so jumping to the end from the table of contents
-- doesn't count. Devices merge by the larger fraction, not by clock; a reset
-- raises `epoch`, and a higher epoch replaces everything before it.

local Furthest = {}

Furthest.DWELL_SECONDS = 8
Furthest.STEP_MAX = 0.03

-- A record read from a synced file, or nil when it isn't usable.
function Furthest.normalize(raw)
    if type(raw) ~= "table" then return nil end
    local fraction = raw.fraction
    if type(fraction) ~= "number" or not (fraction >= 0 and fraction <= 1) then
        return nil
    end
    local record = {}
    for k, v in pairs(raw) do record[k] = v end
    record.epoch = type(raw.epoch) == "number" and raw.epoch or 0
    record.reachedAt = type(raw.reachedAt) == "number" and raw.reachedAt or 0
    return record
end

-- The furthest of two records; the same pair gives the same answer in either order.
function Furthest.merge(a, b)
    if not a or not b then return a or b end
    if a.epoch ~= b.epoch then return a.epoch > b.epoch and a or b end
    if a.fraction ~= b.fraction then return a.fraction > b.fraction and a or b end
    if a.reachedAt ~= b.reachedAt then return a.reachedAt > b.reachedAt and a or b end
    return (a.deviceId or "") >= (b.deviceId or "") and a or b
end

-- Whether moving from `previous` to `nextf` is turning pages forward.
function Furthest.counts_as_reading(previous, nextf)
    return previous ~= nil and nextf > previous and nextf - previous <= Furthest.STEP_MAX
end

function Furthest.same(a, b)
    if a == b then return true end
    return a ~= nil and b ~= nil
        and a.epoch == b.epoch
        and a.fraction == b.fraction
        and a.reachedAt == b.reachedAt
        and a.deviceId == b.deviceId
end

return Furthest
