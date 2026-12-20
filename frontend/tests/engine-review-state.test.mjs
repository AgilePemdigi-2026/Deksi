import assert from 'node:assert/strict'
import test from 'node:test'
import * as state from '../src/features/admin/engineReviewState.ts'
const marker = {id:17,period:'Q3 2026',contentDigest:'a'.repeat(64),resultDigest:'b'.repeat(64),decision:'approved'}
const memory = () => {const map = new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)}}
test('review marker survives reload with identity only and cannot overwrite another operation',()=>{
  const storage=memory(); state.savePendingReview(storage,marker)
  assert.deepEqual(state.loadPendingReview(storage),marker)
  assert.throws(()=>state.savePendingReview(storage,{...marker,id:18}))
  assert.throws(()=>state.clearPendingReview(storage,{...marker,id:18}))
  state.clearPendingReview(storage,marker);assert.equal(state.loadPendingReview(storage),null)
})
test('unavailable, corrupt, and silently failing session storage fail closed',()=>{
  assert.throws(()=>state.loadPendingReview({getItem(){throw Error('denied')}}))
  assert.throws(()=>state.loadPendingReview({getItem(){return '{broken'}}))
  assert.throws(()=>state.savePendingReview({getItem(){return null},setItem(){}},marker))
})
test('only exact request and audit bindings confirm a decision; fresh status is separate',()=>{
  const row={...marker,status:'approved',current:false,review:{...marker}}
  assert.equal(state.matchesStoredDecision(marker,row),true)
  assert.equal(state.matchesStoredDecision(marker,{...row,id:18}),false)
  assert.equal(state.matchesStoredDecision(marker,{...row,contentDigest:'c'.repeat(64)}),false)
  assert.equal(state.matchesStoredDecision(marker,{...row,review:{...marker,resultDigest:'c'.repeat(64)}}),false)
  assert.equal(state.matchesStoredDecision(marker,{...row,review:null}),false)
  assert.equal(state.matchesStoredDecision(marker,{...row,review:{...marker,decision:'rejected'}}),false)
})

test('expert identity survives recovery and a different economist never confirms the submitted review',()=>{
  const expertReview={expertName:'Ekonom Uji',reviewedOn:'2025-04-02',confirmed:true}
  const pending={...marker,expertReview}, storage=memory()
  state.savePendingReview(storage,pending)
  assert.deepEqual(state.loadPendingReview(storage),pending)
  const audit={...marker,expertReview:{...expertReview,recordedAt:'2025-04-03T00:00:00Z',contentDigest:marker.contentDigest,resultDigest:marker.resultDigest}}
  const row={...marker,status:'approved',current:true,review:audit}
  assert.equal(state.matchesStoredDecision(pending,row),true)
  assert.equal(state.matchesStoredDecision(pending,{...row,review:{...audit,expertReview:null}}),false)
  assert.equal(state.matchesStoredDecision(pending,{...row,review:{...audit,expertReview:{...audit.expertReview,expertName:'Ekonom Berbeda'}}}),false)
  assert.throws(()=>state.savePendingReview(storage,{...pending,expertReview:{...expertReview,expertName:'Ekonom Berbeda'}}))
})
