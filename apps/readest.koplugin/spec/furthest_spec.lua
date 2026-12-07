require("spec_helper")
local Furthest = require("readest_furthest")

-- Fork: the furthest place read, merged by the larger fraction across devices.
-- The same rules as apps/readest-app/src/services/sync/file/furthest.ts.

local function at(fraction, over)
    local record = { epoch = 0, fraction = fraction, reachedAt = 100 }
    for k, v in pairs(over or {}) do record[k] = v end
    return record
end

describe("Furthest.merge", function()
    it("keeps the larger fraction whichever side it is on", function()
        assert.are.equal(0.5, Furthest.merge(at(0.3), at(0.5)).fraction)
        assert.are.equal(0.5, Furthest.merge(at(0.5), at(0.3)).fraction)
    end)
    it("returns the one side that exists", function()
        assert.are.equal(0.4, Furthest.merge(nil, at(0.4)).fraction)
        assert.are.equal(0.4, Furthest.merge(at(0.4), nil).fraction)
        assert.is_nil(Furthest.merge(nil, nil))
    end)
    it("lets a reset (higher epoch) replace a larger fraction recorded before it", function()
        local merged = Furthest.merge(at(0.9, { epoch = 1 }), at(0.2, { epoch = 2, reachedAt = 500 }))
        assert.are.equal(2, merged.epoch)
        assert.are.equal(0.2, merged.fraction)
        assert.are.equal(0.2, Furthest.merge(at(0.2, { epoch = 2 }), at(0.9, { epoch = 1 })).fraction)
    end)
    it("keeps the later record on an equal fraction", function()
        local merged = Furthest.merge(at(0.5, { reachedAt = 100, deviceId = "a" }),
            at(0.5, { reachedAt = 200, deviceId = "b" }))
        assert.are.equal("b", merged.deviceId)
    end)
    it("gives the same answer in either order", function()
        local a, b = at(0.5, { deviceId = "a" }), at(0.5, { deviceId = "b" })
        assert.same(Furthest.merge(a, b), Furthest.merge(b, a))
    end)
end)

describe("Furthest.normalize", function()
    it("accepts a well-formed record and defaults a missing epoch", function()
        assert.are.equal(0.4, Furthest.normalize(at(0.4, { xpointer = "/body/p" })).fraction)
        assert.are.equal(0, Furthest.normalize({ fraction = 0.2, reachedAt = 5 }).epoch)
    end)
    it("drops what isn't usable", function()
        assert.is_nil(Furthest.normalize("x"))
        assert.is_nil(Furthest.normalize({ epoch = 0 }))
        assert.is_nil(Furthest.normalize(at(1.5)))
        assert.is_nil(Furthest.normalize(at(-0.1)))
    end)
end)

describe("Furthest.counts_as_reading", function()
    it("counts a small step forward", function()
        assert.is_true(Furthest.counts_as_reading(0.4, 0.4 + Furthest.STEP_MAX / 2))
    end)
    it("does not count a jump, a step back, staying put, or the first position", function()
        assert.is_false(Furthest.counts_as_reading(0.1, 0.9))
        assert.is_false(Furthest.counts_as_reading(0.5, 0.49))
        assert.is_false(Furthest.counts_as_reading(0.5, 0.5))
        assert.is_false(Furthest.counts_as_reading(nil, 0.5))
    end)
end)
