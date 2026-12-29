.PHONY: build release

build:
	npm run build

BUMP ?= patch
export BUMP

release:
	@set -eu; \
	case "$$BUMP" in patch|minor|major) ;; *) echo "BUMP must be patch, minor or major" >&2; exit 1 ;; esac; \
	test "$$(git branch --show-current)" = main || { echo "Release from main" >&2; exit 1; }; \
	test -z "$$(git status --porcelain)" || { echo "Working tree is dirty" >&2; exit 1; }; \
	git fetch --tags origin main; \
	test "$$(git rev-parse HEAD)" = "$$(git rev-parse FETCH_HEAD)" || { echo "Sync main with origin first" >&2; exit 1; }; \
	last=$$(git tag --list --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$$' | head -1); \
	test "$$last" = "v$$(node -p 'require("./package.json").version')" || { echo "Check package.json and latest tag $$last" >&2; exit 1; }; \
	npm version "$$BUMP" --git-tag-version --tag-version-prefix=v --ignore-scripts -m 'Release RightHand %s'; \
	next=$$(git describe --exact-match --match 'v[0-9]*' HEAD); \
	echo "$$last -> $$next"; \
	git push --atomic origin refs/heads/main "refs/tags/$$next"
