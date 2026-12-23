import { planClaimTransfers, type ClaimTransferInput } from './claimTransfers'

self.onmessage = (event: MessageEvent<ClaimTransferInput>) => {
  self.postMessage(planClaimTransfers(event.data))
}
