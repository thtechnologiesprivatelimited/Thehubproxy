FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /out/api ./cmd/api \
 && CGO_ENABLED=0 go build -trimpath -o /out/worker ./cmd/worker
RUN go install github.com/pressly/goose/v3/cmd/goose@v3.26.0

FROM alpine:3.21
# ffmpeg: the worker transcodes uploaded video → HLS ladder + posters.
RUN apk add --no-cache ca-certificates tzdata wget ffmpeg
WORKDIR /app
COPY --from=build /out/api /out/worker /app/
COPY --from=build /go/bin/goose /app/goose
COPY migrations /app/migrations
EXPOSE 8080
# CMD (not ENTRYPOINT) so compose `command:` overrides work: the worker
# container runs /app/worker, deploy runs /app/goose.
CMD ["/app/api"]
