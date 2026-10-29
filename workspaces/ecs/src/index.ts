// @leyyo/core first: it loads its Symbol.metadata polyfill and the system values.
import '@leyyo/core';

export {
  ECS_FIELDS,
  EcsSchemaProvider,
  type EcsComponentTemplate,
  type EcsContextField,
  type EcsFieldType,
  type EcsMapping,
  type EcsTarget,
} from './ecs.ts';
