.PHONY: deps tools vet test build sqlc run run-worker migrate-up migrate-status dev-stack dev-down tidy

deps:
	go mod download

tools:
	go install github.com/sqlc-dev/sqlc/cmd/sqlc@latest
	go install github.com/pressly/goose/v3/cmd/goose@latest

tidy:
	go mod tidy

vet:
	go vet ./...

test:
	go test ./... -count=1

build:
	CGO_ENABLED=0 go build -trimpath -o bin/api ./cmd/api
	CGO_ENABLED=0 go build -trimpath -o bin/worker ./cmd/worker

sqlc:
	sqlc generate

run:
	go run ./cmd/api

run-worker:
	go run ./cmd/worker

# DATABASE_URL must point at the dev Postgres (see compose.dev.yml → :5436).
migrate-up:
	goose -dir migrations postgres "$(DATABASE_URL)" up

migrate-status:
	goose -dir migrations postgres "$(DATABASE_URL)" status

dev-stack:
	docker compose -f compose.dev.yml up -d

dev-down:
	docker compose -f compose.dev.yml down
