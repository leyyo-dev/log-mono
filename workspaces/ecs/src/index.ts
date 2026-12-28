// The guard first: a second copy fails before any of its code runs; it imports @leyyo/core, which
// loads its Symbol.metadata polyfill and the system values.
import './leyyo/guard.ts';

export {
  ECS_FIELDS,
  EcsSchemaProvider,
  type EcsComponentTemplate,
  type EcsContextField,
  type EcsDynamicTemplate,
  type EcsFieldType,
  type EcsMapping,
  type EcsTarget,
} from './ecs.ts';
