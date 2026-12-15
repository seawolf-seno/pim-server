-- Tests for server/modules/pim_struggles.lib.lua. Run: lua5.4 tests/test_struggles.lua
-- The school is fictional, like fixtures/school.

local here = arg[0]:match("^(.*)/[^/]*$") or "."
local W = dofile(here .. "/../server/modules/pim_struggles.lib.lua")

local function school()
	return {
		domain = "pim.test",
		people = {
			okafor = { name = "Mr. Okafor", role = "staff" },
			rteague29 = { name = "Rowan Teague", role = "student" },
			jmarchetti29 = { name = "Jules Marchetti", role = "student" },
			kosei30 = { name = "Kenji Osei", role = "student" },
			-- Listed as a student of a class by mistake: still not a student.
			haddad = { name = "Ms. Haddad", role = "staff" },
		},
		classes = {
			{ id = "biology", name = "Biology", teacher = "okafor", students = { "rteague29", "jmarchetti29", "haddad" } },
			{ id = "english10", name = "English 10", teacher = "haddad", students = { "rteague29", "kosei30" } },
		},
	}
end

local failures, count = 0, 0
local function test(name, fn)
	count = count + 1
	local ok, err = pcall(fn)
	if not ok then
		failures = failures + 1
		print("FAIL " .. name .. ": " .. tostring(err))
	end
end
local function eq(got, want, what)
	if got ~= want then
		error(string.format("%s: got %s, want %s", what or "value", tostring(got), tostring(want)), 2)
	end
end

test("a student of the class may post", function()
	eq(W.class_for(school(), "rteague29", "biology").teacher, "okafor", "Rowan, Biology")
	eq(W.class_for(school(), "kosei30", "english10").id, "english10", "Kenji, English 10")
end)

test("everyone else is refused the same way (nil)", function()
	local s = school()
	eq(W.class_for(s, "kosei30", "biology"), nil, "not in the class")
	eq(W.class_for(s, "okafor", "biology"), nil, "the class's teacher")
	eq(W.class_for(s, "haddad", "biology"), nil, "staff listed as a student")
	eq(W.class_for(s, "rteague29", "chemistry"), nil, "no such class")
	eq(W.class_for(s, "nobody", "biology"), nil, "no such person")
	eq(W.class_for(s, "rteague29", nil), nil, "no class given")
	eq(W.class_for(nil, "rteague29", "biology"), nil, "no school file")
end)

test("a student's classes, in school order", function()
	local mine = W.classes_for(school(), "rteague29")
	eq(#mine, 2, "count")
	eq(mine[1].id .. "/" .. mine[1].name, "biology/Biology", "first")
	eq(mine[2].id, "english10", "second")
	eq(#W.classes_for(school(), "okafor"), 0, "a teacher has none")
	eq(#W.classes_for(nil, "rteague29"), 0, "no school file")
end)

test("clean: one line, spaces squeezed", function()
	eq(W.clean("  I don't get\n\nmitosis\tat all  "), "I don't get mitosis at all", "lines and tabs")
	eq(W.clean("a\r\nb\0c\127d"), "a b c d", "control characters")
	eq(W.clean("   \n\t "), nil, "only spaces")
	eq(W.clean(""), nil, "empty")
	eq(W.clean(nil), nil, "missing")
	eq(W.clean("ok \255 bad"), nil, "not UTF-8")
end)

test("clean: at most 500 characters, counted as characters", function()
	eq(utf8.len(W.clean(string.rep("é", 600))), 500, "accented letters")
	eq(W.clean(string.rep("a", 500)), string.rep("a", 500), "exactly 500 stays")
	eq(W.clean(string.rep("a", 499) .. " b"), string.rep("a", 499), "no trailing space after the cut")
	eq(W.clean("abcdef", 3), "abc", "custom length")
end)

test("timestamp with the local offset", function()
	local function fake(fmt) return fmt == "%z" and "-0800" or "2026-12-14T09:41:00" end
	eq(W.timestamp(0, fake), "2026-12-14T09:41:00-08:00", "Pacific")
	eq(W.iso_offset("+0530"), "+05:30", "India")
	eq(W.iso_offset("+0000"), "+00:00", "UTC")
	eq(W.iso_offset("junk"), "Z", "unknown")
	assert(W.timestamp(os.time()):match("^%d%d%d%d%-%d%d%-%d%dT%d%d:%d%d:%d%d[+-]%d%d:%d%d$"), "real clock")
end)

test("limit: 5 per hour per key, a sliding window", function()
	local L = W.limiter(5, 3600)
	for i = 1, 5 do eq(L:allow("a", 1000 + i), true, "post " .. i) end
	eq(L:allow("a", 1010), false, "6th in the hour")
	eq(L:allow("b", 1010), true, "another key is separate")
	eq(L:allow("a", 1000 + 3600), false, "the first post is still inside the hour")
	eq(L:allow("a", 1001 + 3600), true, "the first post has left the window")
	eq(L:allow("a", 1001 + 3600), false, "and the 5 are used again")
end)

test("limit: refused posts don't count", function()
	local L = W.limiter(1, 60)
	eq(L:allow("a", 0), true, "first")
	for t = 1, 50 do L:allow("a", t) end
	eq(L:allow("a", 61), true, "free again after the window")
end)

test("limit: prune forgets quiet keys", function()
	local L = W.limiter(5, 60)
	L:allow("a", 0); L:allow("b", 50)
	L:prune(70)
	eq(L:size(), 1, "only b is left")
	L:prune(200)
	eq(L:size(), 0, "empty")
end)

print(string.format("%d tests, %d failed", count, failures))
os.exit(failures == 0 and 0 or 1)
