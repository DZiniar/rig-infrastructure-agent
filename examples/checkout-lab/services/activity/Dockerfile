# The smallest service in the lab: a static Go binary on an empty base image.
# Multi-stage build keeps the runtime layer at a few megabytes.
FROM golang:1.25-alpine AS build

WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags '-s -w' -o /out/activity .

FROM scratch
COPY --from=build /out/activity /activity
USER 65532:65532
EXPOSE 8090
ENTRYPOINT ["/activity"]
