STAG_BUILD ?= ../stag/_build/default/bin/stag_build/main.exe

SINK ?= ../sink/sink

.PHONY: check deps test native example
check: deps
	$(STAG_BUILD) build
	$(STAG_BUILD) fmt -check

deps:
	mkdir -p vendor/sink
	cp $(SINK)/stag $(SINK)/*.stag $(SINK)/*.stagi vendor/sink/

test: deps
	$(STAG_BUILD) test rag_test
	$(STAG_BUILD) test -js rag_test

example: deps
	$(STAG_BUILD) exec example

native: deps
	$(STAG_BUILD) test -compiled rag_test
