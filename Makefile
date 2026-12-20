STAG_BUILD ?= ../stag/_build/default/bin/stag_build/main.exe

.PHONY: check
check:
	$(STAG_BUILD) build
	$(STAG_BUILD) fmt -check
