FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /out/api ./cmd/api \
 && CGO_ENABLED=0 go build -trimpath -o /out/worker ./cmd/worker \
 && CGO_ENABLED=0 go build -trimpath -o /out/platformctl ./cmd/platformctl

FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata wget
WORKDIR /app
COPY --from=build /out/api /out/worker /out/platformctl /app/
COPY migrations /app/migrations
EXPOSE 8080
# CMD (not ENTRYPOINT) so compose `command:` can override it — the worker
# container runs /app/worker, tenant setup runs /app/platformctl.
CMD ["/app/api"]
