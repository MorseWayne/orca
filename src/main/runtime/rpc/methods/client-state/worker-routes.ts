import { defineMethod } from '../../core'
import { draftRequest } from '../../../../../shared/rpc-contract/client-ui/worker-route-params'
import { workerRouteSettings } from '../../../orchestration/policy/route-rpc'
export const WORKER_ROUTE_METHODS = [
  defineMethod({
    name: 'settings.workerRoutes',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: (_, ctx) => workerRouteSettings(ctx)
  }),
  defineMethod({
    name: 'settings.workerRouteDraft',
    permission: 'settings-write',
    share: 'not-shared',
    params: draftRequest,
    handler: (params, ctx) => workerRouteSettings(ctx, params)
  })
]
