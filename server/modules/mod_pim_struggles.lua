-- mod_pim_struggles: the struggle wall. Load as a component:
--
--   Component "struggles.pim.test" "pim_struggles"
--       pim_struggles_archive = "none"   -- or "sender": leadership's call, see below
--
-- A student sends a message to struggles.<domain> with a body and
--   <struggle xmlns="urn:pacos:pim:struggle" class="CLASS-ID"/>
-- If they are a student of that class (school.json), the server cleans the text
-- (one line, at most 500 characters), counts it against a limit (5 per student
-- per class per hour by default), and sends it to the class's teacher as a new
-- message from struggles.<domain>, not from the student:
--   <struggle xmlns="urn:pacos:pim:struggle" class="CLASS-ID" at="2026-12-14T09:41:00-08:00"/>
-- plus the body. Nothing of the student's stanza is copied (no id, no
-- resource, no other elements). An offline teacher finds it in their archive.
-- OmaMastery's docs/struggle-wall-pim.md is the other half.
--
-- Every refusal (not a student of the class, no such class, no <struggle>,
-- empty text) gets the same not-allowed error, so a refusal says nothing about
-- the class. Over the limit is policy-violation: only a student of the class
-- can get that far, so it tells them nothing new.
--
-- disco#items on struggles.<domain> lists the asking student's own classes
-- (node = class id, name = class name), for a client's "Stuck?" button.
--
-- Privacy:
--   * The limit's counters are memory only, keyed by an HMAC of login and class
--     with a key made fresh each time the module loads, and never written down.
--   * No login, name or post text in any log line. The module logs one count
--     an hour (forwarded, refused, over the limit), not a line per post, so log
--     times can't be matched against anything else.
--   * pim_struggles_archive (required; there is no default):
--       "sender": the student's own copy of each post is kept in their account's
--                 safety archive (docs/policy.md), so an archive reader could
--                 find who wrote a post through the policy's process. The
--                 teacher still never sees who. mod_mam doesn't archive messages
--                 sent to a server address like this one, so the module stores
--                 the copy itself, and expires it with the archive. If it can't,
--                 the post is refused rather than sent unarchived.
--       "none":   nothing of the student's side is archived (their copy,
--                 receipts, refusals), so nobody can find who wrote a post. The
--                 teacher's copy (with no sender) is archived either way.
--     Unset or anything else: the wall refuses every post until it is set.
--
-- Config (on the component; pim_school_file is usually global):
--   pim_school_file = "/var/lib/pim/school.json"
--   pim_struggles_archive = "none"   -- or "sender"
--   pim_struggles_limit = 5          -- posts per student per class
--   pim_struggles_window = 3600      -- in this many seconds

local st = require "util.stanza";
local jid_split = require "util.jid".split;
local hmac_sha256 = require "util.hashes".hmac_sha256;
local random_bytes = require "util.random".bytes;
local new_id = require "util.id".medium;
local datestamp = require "util.datetime".date;
local storagemanager = require "core.storagemanager";
local configmanager = require "core.configmanager";

local rules = module:require("pim_struggles");
local load_school = module:require("pim_school");
local now = module:require("pim_clock");

local xmlns = rules.xmlns;
local school_file = module:get_option_path("pim_school_file", nil, "data");
local archive = module:get_option_string("pim_struggles_archive");
local limit = module:get_option_integer("pim_struggles_limit", 5, 1);
local window = module:get_option_integer("pim_struggles_window", 3600, 60);

if archive ~= "none" and archive ~= "sender" then
	module:log("error", "pim_struggles_archive must be \"none\" or \"sender\" (a decision for "
		.. "leadership, see docs/plan.md); the struggle wall refuses posts until it is set");
	archive = nil;
end

local school = load_school(school_file);
module:hook_global("config-reloaded", function() school = load_school(school_file); end);

local secret = random_bytes(32);
local limiter = rules.limiter(limit, window);
local counts = { forwarded = 0, refused = 0, limited = 0 };

local function login_of(jid)
	local node, host = jid_split(jid);
	if school and node and host == school.domain then return node; end
	return nil;
end

-- "sender": the student's copy, in their own archive (mod_mam's store on the
-- school's VirtualHost), marked for the archive's expiry like any message.
local senders_archive, cleanup_map;
local function keep_senders_copy(login, stanza)
	if not senders_archive then return false; end
	local ok, err = senders_archive:append(login, nil, st.clone(stanza), os.time(), module.host);
	if not ok then
		module:log("error", "Couldn't keep a post in its sender's archive, so it was refused: %s", err);
		return false;
	end
	if cleanup_map then cleanup_map:set(datestamp(), login, true); end
	return true;
end

local function refuse(origin, stanza)
	counts.refused = counts.refused + 1;
	origin.send(st.error_reply(stanza, "cancel", "not-allowed", "This can't be posted to the struggle wall."));
	return true;
end

module:hook("message/host", function(event)
	local origin, stanza = event.origin, event.stanza;
	local kind = stanza.attr.type or "normal";
	if kind == "error" then return true; end -- never answer an error
	if not archive then
		origin.send(st.error_reply(stanza, "cancel", "service-unavailable", "The struggle wall isn't set up yet."));
		return true;
	end
	if kind ~= "chat" and kind ~= "normal" then return refuse(origin, stanza); end

	local login = login_of(stanza.attr.from);
	local tag = stanza:get_child("struggle", xmlns);
	local class = login and tag and rules.class_for(school, login, tag.attr.class);
	local text = class and rules.clean(stanza:get_child_text("body"));
	if not text then return refuse(origin, stanza); end

	local key = hmac_sha256(secret, login .. "\0" .. class.id);
	if not limiter:allow(key, os.time()) then
		counts.limited = counts.limited + 1;
		origin.send(st.error_reply(stanza, "wait", "policy-violation",
			("That's %d posts for this class in the last hour. Try again later."):format(limit)));
		return true;
	end

	if archive == "sender" and not keep_senders_copy(login, stanza) then
		origin.send(st.error_reply(stanza, "wait", "internal-server-error", "The struggle wall couldn't take that. Try again later."));
		return true;
	end

	local at = rules.timestamp(os.time(now()));
	module:send(st.message({ from = module.host, to = class.teacher .. "@" .. school.domain,
		type = "chat", id = new_id() })
		:tag("struggle", { xmlns = xmlns, class = class.id, at = at }):up()
		:text_tag("body", text));
	counts.forwarded = counts.forwarded + 1;

	-- A delivery receipt (XEP-0184), so the client can say "Sent". Never stored.
	if stanza.attr.id and stanza:get_child("request", "urn:xmpp:receipts") then
		origin.send(st.message({ from = module.host, to = stanza.attr.from, type = kind, id = new_id() })
			:tag("received", { xmlns = "urn:xmpp:receipts", id = stanza.attr.id }):up()
			:tag("no-store", { xmlns = "urn:xmpp:hints" }):up());
	end
	return true;
end);

-- disco: what this is, and the asking student's classes.
module:hook("iq-get/host/http://jabber.org/protocol/disco#info:query", function(event)
	local reply = st.reply(event.stanza):query("http://jabber.org/protocol/disco#info")
		:tag("identity", { category = "component", type = "generic", name = "Struggle wall" }):up()
		:tag("feature", { var = "http://jabber.org/protocol/disco#info" }):up()
		:tag("feature", { var = "http://jabber.org/protocol/disco#items" }):up()
		:tag("feature", { var = xmlns }):up();
	event.origin.send(reply);
	return true;
end);

module:hook("iq-get/host/http://jabber.org/protocol/disco#items:query", function(event)
	local reply = st.reply(event.stanza):query("http://jabber.org/protocol/disco#items");
	local login = login_of(event.stanza.attr.from);
	if login and archive then
		for _, class in ipairs(rules.classes_for(school, login)) do
			reply:tag("item", { jid = module.host, node = class.id, name = class.name }):up();
		end
	end
	event.origin.send(reply);
	return true;
end);

-- "none": keep the student's side out of the safety archive (mod_mam on the
-- school's VirtualHost asks "archive-should-store" before storing anything).
local function keep_out(event)
	local stanza = event.stanza;
	local _, to_host = jid_split(stanza.attr.to);
	local _, from_host = jid_split(stanza.attr.from);
	-- mod_mam skips messages to a bare host like this one today; this keeps it so.
	if to_host == module.host then return false; end -- a student's own copy of a post
	if from_host == module.host and not stanza:get_child("struggle", xmlns) then
		return false; -- receipts and refusals sent back to a student
	end
end

local hooked_host;
module:on_ready(function()
	if not archive or not school then return; end
	if archive == "sender" then
		local store = configmanager.get(school.domain, "archive_store") or "archive";
		senders_archive = storagemanager.open(school.domain, store, "archive");
		cleanup_map = storagemanager.open(school.domain, "archive_cleanup", "map");
		return;
	end
	local host = prosody.hosts[school.domain];
	if not host then
		module:log("error", "No VirtualHost %s, so students' copies of posts can't be kept out of "
			.. "the archive; refusing posts", school.domain);
		archive = nil;
		return;
	end
	host.events.add_handler("archive-should-store", keep_out, 10);
	hooked_host = host;
end);

function module.unload()
	if hooked_host then hooked_host.events.remove_handler("archive-should-store", keep_out); end
end

-- Counts only, once an hour, and only when something happened.
module:add_timer(3600, function()
	if counts.forwarded + counts.refused + counts.limited > 0 then
		module:log("info", "Struggle wall, last hour: %d forwarded, %d refused, %d over the limit",
			counts.forwarded, counts.refused, counts.limited);
	end
	counts.forwarded, counts.refused, counts.limited = 0, 0, 0;
	limiter:prune(os.time());
	return 3600;
end);

module:log("info", "Struggle wall ready (archive: %s, limit %d per %ds)", archive or "not set", limit, window);
