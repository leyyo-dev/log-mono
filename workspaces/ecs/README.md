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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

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
      to.field('user.id', read(ctx.tokens.userId));
      to.label('tenant', read(ctx.tokens.tenantId));
    },
  })
  .attach();
logger.setFormat('json');
```

`ecs.buildTemplate()` gives the Elasticsearch component template of the fields; attach it to the log index or data stream (e.g. as `logs@custom`).

A line written in a span of OpenTelemetry (`@leyyo/app-otel`) carries its ids in `trace.id` and `span.id`, so Kibana joins the logs of a call with its trace.
