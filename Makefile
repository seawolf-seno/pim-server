.PHONY: test test-seed test-lua live-web dev-up dev-down

test: test-seed test-lua

test-seed:
	python3 -I -m unittest discover -s tests -p 'test_*.py'

test-lua:
	lua5.4 tests/test_schedule.lua
	lua5.4 tests/test_rooms.lua

# Needs the dev server running, pinned: PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
live-web:
	node tests/live_web.mjs

dev-up:
	bin/pim-dev up

dev-down:
	bin/pim-dev down
