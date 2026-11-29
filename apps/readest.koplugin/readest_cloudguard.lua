-- Fork: keeps the plugin off Readest Cloud while WebDAV sync is on.
--
-- Every request to Readest's servers (sync, library, statistics, sign-in and
-- token refresh) is a Spore call made through ReadestSyncClient or
-- SupabaseAuthClient, and both wrap their Spore client with CloudGuard.wrap.
-- While `blocked` is set, any such call fails before it reaches the network,
-- so a code path the WebDAV switch doesn't cover still can't contact them.

local CloudGuard = {
    blocked = false,
    MESSAGE = "Readest Cloud is off while WebDAV sync is on",
}

-- Spore client methods that only configure the client, never send anything.
local LOCAL_METHODS = { reset_middlewares = true, enable = true, enable_if = true }

function CloudGuard.wrap(client)
    local proxy = {}
    return setmetatable(proxy, {
        __index = function(_, key)
            local value = client[key]
            if type(value) ~= "function" then return value end
            return function(self, ...)
                if CloudGuard.blocked and not LOCAL_METHODS[key] then
                    error(CloudGuard.MESSAGE, 0)
                end
                return value(self == proxy and client or self, ...)
            end
        end,
        __newindex = client,
    })
end

return CloudGuard
