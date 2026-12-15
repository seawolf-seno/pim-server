.PHONY: test test-seed test-lua live-web ubuntu-check dev-up dev-down

DOCKER ?= docker

test: test-seed test-lua

test-seed:
	python3 -I -m unittest discover -s tests -p 'test_*.py'

test-lua:
	lua5.4 tests/test_schedule.lua
	lua5.4 tests/test_rooms.lua
	lua5.4 tests/test_struggles.lua

# Needs the dev server running, pinned: PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
live-web:
	node tests/live_web.mjs

# The dev workflow and deploy/ubuntu/install.sh in a throwaway Ubuntu 24.04
# container. Without access to the docker socket: make ubuntu-check DOCKER="sudo docker"
ubuntu-check:
	$(DOCKER) run --rm --name oma-ubuntu-check --memory 2g -v "$(CURDIR)":/src:ro \
		ubuntu:24.04 bash /src/tests/ubuntu/check.sh

dev-up:
	bin/pim-dev up

dev-down:
	bin/pim-dev down
