STAG_ROOT ?= ../stag
STAG_BUILD ?= ../stag/_build/default/bin/stag_build/main.exe

SINK ?= ../sink/sink
STDLIB ?= ../stag-stdlib
STAG_WEB ?= ../stag-web

.PHONY: check deps test native example
check: deps
	$(STAG_BUILD) build
	$(STAG_BUILD) fmt -check

deps:
	mkdir -p vendor/sink vendor/serialization
	cp -f $(STDLIB)/serialization/stag $(STDLIB)/serialization/*.stag $(STDLIB)/serialization/*.stagi vendor/serialization/
	cp -f $(SINK)/stag $(SINK)/*.stag $(SINK)/*.stagi vendor/sink/

test: deps
	$(STAG_BUILD) test rag_test
	$(STAG_BUILD) test -js rag_test

example: deps
	$(STAG_BUILD) exec example

node_modules/.rag-installed: package.json package-lock.json
	npm ci --ignore-scripts
	touch $@

.PHONY: web local-web static serve worker-native
local-web: deps node_modules/.rag-installed
	STAG_ROOT="$(STAG_ROOT)" node frontend/editor/build.mjs
	mkdir -p vendor/web
	cp -f $(STAG_WEB)/web/browser-host.mjs vendor/web/
	$(STAG_BUILD) compile local_engine --target=js -o frontend/local/engine.mjs
	node frontend/assets.mjs --worker

static: local-web
	node frontend/assets.mjs

web: local-web
	$(STAG_BUILD) compile worker --target=js -o backend/worker/engine.mjs

serve: web
	node backend/main.mjs

worker-native: deps
	$(STAG_BUILD) compile worker -o backend/worker/engine.exe

native: deps
	$(STAG_BUILD) test -compiled rag_test
