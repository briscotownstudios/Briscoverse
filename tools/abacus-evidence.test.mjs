import test from 'node:test'
import assert from 'node:assert/strict'
import {auditEvidence} from './abacus-evidence.mjs'
const entry = () => ({id:'synthetic-a',status:'proposed',partnershipConfirmed:false,
 images:[{file:'invented-reference',review:'individual',role:'architecture'}],
 footprintApproval:'approved',terrainApproval:'approved',dimensions:{basis:'approved-design',evidence:'synthetic design decision'}})
const check = entries => auditEvidence(entries,['synthetic-a'])
test('approved synthetic design ready; inputs untouched',()=>{const e=entry(),copy=structuredClone(e);assert.deepEqual(check([e]).ready,[e.id]);assert.deepEqual(e,copy)})
test('null inventory rejected',()=>assert.ok(auditEvidence(null,null).errors.length))
test('missing record rejected',()=>assert.ok(check([]).errors.length))
test('duplicate record rejected',()=>assert.deepEqual(check([entry(),entry()]).ready,[]))
test('unexpected record rejected',()=>assert.ok(check([{...entry(),id:'other'}]).errors.length))
test('completed claim rejected',()=>assert.ok(check([{...entry(),status:'operating'}]).errors.length))
test('partnership claim rejected',()=>assert.ok(check([{...entry(),partnershipConfirmed:true}]).errors.length))
for(const [field,value] of [['images',[]],['images',[{file:'logo',review:'individual',role:'logo'}]],['images',[{file:'ref',review:'contact-sheet',role:'architecture'}]],['footprintApproval',null],['terrainApproval',null],['dimensions',{basis:'map-pin',evidence:'percentages'}]])
 test(`blocks ${field} ${JSON.stringify(value)}`,()=>{const r=check([{...entry(),[field]:value,placementRequested:true}]);assert.equal(r.blocked.length,1);assert.ok(r.errors.includes('synthetic-a: placement denied'));assert.deepEqual(r.ready,[])})
test('pending evidence is valid inventory, never ready',()=>{const r=check([{...entry(),footprintApproval:null}]);assert.deepEqual(r.errors,[]);assert.deepEqual(r.ready,[]);assert.equal(r.blocked.length,1)})
