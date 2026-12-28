<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
░██
░██
░██ ░███████  ░████████        ░███████  ░███████  ░███████
░██░██    ░██░██    ░██░██████░██    ░██░██    ░██░██
░██░██    ░██░██    ░██       ░█████████░██        ░███████
░██░██    ░██░██   ░███       ░██       ░██    ░██       ░██
░██ ░███████  ░█████░██        ░███████  ░███████  ░███████
                    ░██
              ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 log
🟩 ecs
🟩 elastic
🟩 elasticsearch
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/log-ecs

The Elastic log schema of the Leyyo platform: log lines in Elastic Common Schema, for Elasticsearch and Kibana, and the index template of their fields.

```bash
npm install @leyyo/log-ecs @leyyo/core
```

```ts
import { logger } from '@leyyo/core';
import { EcsSchemaProvider } from '@leyyo/log-ecs';

const ecs = EcsSchemaProvider.create()
  .schema({
    context: (read, to) => {
      to.field('user.id', read(ctx.tokens.userId, { isClear: true }));
      to.label('tenant', read(ctx.tokens.tenantId));
    },
  })
  .attach();
logger.setFormat('json');
```

`read` masks a value its call marks as personal data (`[Redacted]`). `{ isClear: true }` reads it
clear for this mapping, so `user.id` stays filterable in Kibana; the same value elsewhere on the line
stays masked (common-t1798). Ask for it only for a value fit for every reader of the logs: an opaque
id, never an email or a name.

`ecs.buildTemplate()` gives the Elasticsearch component template of the fields; attach it to the log index or data stream (e.g. as `logs@custom`). A component template carries no name and no index pattern: the name is in the request that stores it (`PUT _component_template/logs@custom` with the body), the pattern in the index template that composes it (`"index_patterns": ["logs-*"]`, `"composed_of": ["logs@custom"]`). It types the call fields of the packages loaded where it is built, and the Kafka fields of a listener line (`messaging.destination.partition.id`, `messaging.kafka.offset`) always, so a tool that builds it without `@leyyo/broker-kafka` maps them the same (log-t81). Its dynamic template maps every label as a keyword. A developer error's line goes to `ctx.errorWhere`, the errors of a `MultipleError` to `ctx.errorItems` (a JSON text), the call an error was created in, when the line is of another one, to `ctx.errorOrigin.*` (log-t102).

The call fields come without a mapping: the fields that name an OpenTelemetry `attribute` in their rule (`http.request.method`, `http.route`, `url.path`, `rpc.method`, `messaging.destination.name`...) are written under that name, the same name the span of the call carries, and `buildTemplate()` types them. `mapContext` is for the application's own values; mapping such a field again is refused and noted on the line.

A line written in a span of OpenTelemetry (`@leyyo/app-otel`) carries its ids in `trace.id` and `span.id`, so Kibana joins the logs of a call with its trace.
