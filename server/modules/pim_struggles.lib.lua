-- pim_struggles: the struggle wall's rules, with no Prosody dependencies, so
-- plain lua5.4 can test them (tests/test_struggles.lua). mod_pim_struggles is
-- the glue. See the module for what the wall is.

local M = {}

M.xmlns = "urn:pacos:pim:struggle"
M.max_length = 500

-- The class a login may post to: they must be one of its students, with the
-- student role. Anything else is nil, and the module gives every such refusal
-- the same error, so a refusal doesn't say whether the class exists.
function M.class_for(school, login, class_id)
	if type(school) ~= "table" or type(login) ~= "string" or type(class_id) ~= "string" then return nil end
	local person = school.people and school.people[login]
	if not person or person.role ~= "student" then return nil end
	for _, class in ipairs(school.classes or {}) do
		if class.id == class_id then
			for _, student in ipairs(class.students or {}) do
				if student == login then return class end
			end
			return nil
		end
	end
	return nil
end

-- The classes a login can post to, in school order: { {id, name}, ... }.
function M.classes_for(school, login)
	local out = {}
	if type(school) ~= "table" then return out end
	for _, class in ipairs(school.classes or {}) do
		if M.class_for(school, login, class.id) then
			out[#out + 1] = { id = class.id, name = class.name }
		end
	end
	return out
end

-- One line of at most max_length characters, or nil if nothing is left (or the
-- text isn't UTF-8). Line breaks, tabs and other control characters become
-- spaces; runs of spaces become one.
function M.clean(text, max_length)
	max_length = max_length or M.max_length
	if type(text) ~= "string" or not utf8.len(text) then return nil end
	text = text:gsub("[%c\127]", " ")
	text = text:gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
	if text == "" then return nil end
	if utf8.len(text) > max_length then
		text = text:sub(1, utf8.offset(text, max_length + 1) - 1):gsub(" $", "")
	end
	return text
end

-- "-0800" (os.date's %z) as "-08:00".
function M.iso_offset(z)
	local sign, hh, mm = tostring(z):match("^([+-])(%d%d)(%d%d)$")
	if not sign then return "Z" end
	if hh == "00" and mm == "00" then return "+00:00" end
	return sign .. hh .. ":" .. mm
end

-- The forwarded post's time, such as 2026-12-14T09:41:00-08:00, in the server's
-- local time (the school's). date is os.date, or a stand-in for tests.
function M.timestamp(epoch, date)
	date = date or os.date
	return date("%Y-%m-%dT%H:%M:%S", epoch) .. M.iso_offset(date("%z", epoch))
end

-- A sliding-window limit: at most `limit` posts per key in any `window`
-- seconds. Keys are opaque (the module passes a keyed hash of login and class,
-- never the login). Memory only.
local Limiter = {}
Limiter.__index = Limiter

function M.limiter(limit, window)
	return setmetatable({ limit = limit, window = window, hits = {} }, Limiter)
end

local function recent(list, t, window)
	local kept = {}
	for _, at in ipairs(list or {}) do
		if at > t - window then kept[#kept + 1] = at end
	end
	return kept
end

-- Count a post at time t if it is under the limit; false if not.
function Limiter:allow(key, t)
	local list = recent(self.hits[key], t, self.window)
	if #list >= self.limit then
		self.hits[key] = list
		return false
	end
	list[#list + 1] = t
	self.hits[key] = list
	return true
end

-- Forget keys with nothing in the window, so the table doesn't grow.
function Limiter:prune(t)
	for key, list in pairs(self.hits) do
		local kept = recent(list, t, self.window)
		self.hits[key] = #kept > 0 and kept or nil
	end
end

function Limiter:size()
	local n = 0
	for _ in pairs(self.hits) do n = n + 1 end
	return n
end

return M
