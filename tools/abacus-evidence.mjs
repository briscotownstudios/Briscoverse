// Offline evidence gate. Tests use invented records only; no source data belongs here.
export function auditEvidence(entries, expectedIds) {
  const errors = [], blocked = []
  if (!Array.isArray(entries) || !Array.isArray(expectedIds) || !expectedIds.length
      || expectedIds.some(id => typeof id !== 'string' || !id.trim())
      || new Set(expectedIds).size !== expectedIds.length) {
    return {errors: ['invalid inventory contract'], blocked, ready: []}
  }
  const seen = new Set(), ready = []
  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string') { errors.push('invalid entry'); continue }
    const {id} = entry
    if (seen.has(id)) errors.push(`${id}: duplicate entry`)
    seen.add(id)
    if (!expectedIds.includes(id)) errors.push(`${id}: unexpected entry`)
    if (entry.status !== 'proposed') errors.push(`${id}: must remain proposed`)
    if (entry.partnershipConfirmed !== false) errors.push(`${id}: partnership not established by concept evidence`)
    const reasons = []
    if (!Array.isArray(entry.images) || !entry.images.length) reasons.push('no architectural evidence')
    else if (entry.images.some(image => !image || typeof image.file !== 'string'
        || image.review !== 'individual' || image.role !== 'architecture')) reasons.push('individual architectural review required')
    // Pins, logos and relative positions never supply placement authority.
    if (entry.footprintApproval !== 'approved') reasons.push('footprint approval pending')
    if (entry.terrainApproval !== 'approved') reasons.push('terrain approval pending')
    if (!entry.dimensions || entry.dimensions.basis !== 'approved-design'
        || typeof entry.dimensions.evidence !== 'string' || !entry.dimensions.evidence.trim()) reasons.push('dimension basis pending')
    if (entry.placementRequested === true && reasons.length) errors.push(`${id}: placement denied`)
    if (reasons.length) blocked.push({id, reasons})
    else ready.push(id)
  }
  for (const id of expectedIds) if (!seen.has(id)) errors.push(`${id}: missing entry`)
  return {errors, blocked, ready: errors.length ? [] : ready}
}
