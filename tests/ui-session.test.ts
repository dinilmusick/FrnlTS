import { expect, it, vi } from 'vitest';
import { startFrnlUiSession } from '../src/runtime/ui-session.js';
import type { FrnlFrontendApi } from '../src/runtime/frontend-api.js';

it('publishes a projected snapshot, invokes a registered event, and stops', async () => {
  vi.useFakeTimers();
  const invoke = vi.fn();
  const api = {
    inspect: () => ({
      application: { id: 'test' },
      components: [{
        id: 'menu', type: 'tilesMenu', rendered: true, state: 'idle',
        properties: { privateField: 'do not transmit' },
        presentation: { disabled: false, loading: false },
        realized: { mounted: true, visible: true },
        controls: {
          select: { id: 'select', kind: 'event', available: true },
          setState: { id: 'setState', kind: 'setState', available: true },
        },
      }],
    }),
    invoke,
  } as unknown as FrnlFrontendApi;
  const received: Record<string, unknown>[] = [];
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    const body = JSON.parse(String(init?.body));
    received.push(body);
    return Response.json({ command: received.length === 1
      ? { id: 'action', revision: body.revision, componentId: 'menu', controlId: 'select', payload: 'tile' }
      : null });
  });
  const session = startFrnlUiSession({ api, request, allowAction: () => true, approveAction: async () => true });
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('menu', 'select', 'tile');
    expect(received[0].snapshot).toMatchObject({ components: [{ id: 'menu', actions: ['select'] }] });
    expect(JSON.stringify(received)).not.toContain('privateField');
    expect(received[1].completion).toEqual({ id: 'action', status: 'succeeded' });
  } finally {
    session.stop();
    vi.useRealTimers();
  }
  expect(request).toHaveBeenLastCalledWith(session.endpoint, expect.objectContaining({ method: 'DELETE' }));
});


it('preserves live UI visibility states while denying events on unmounted, hidden and disabled controls', async () => {
  vi.useFakeTimers();
  const invoke = vi.fn();
  const component = (
    id: string,
    mounted: boolean,
    visible: boolean,
    disabled = false,
    loading = false,
  ) => ({
    id, type: 'tilesMenu', rendered: true, state: 'idle',
    presentation: { disabled, loading },
    realized: { mounted, visible },
    controls: {
      select: { id: 'select', kind: 'event', available: true },
      setState: { id: 'setState', kind: 'setState', available: true },
    },
  });
  const api = {
    inspect: () => ({
      application: { id: 'app' },
      components: [
        component('ready', true, true),
        component('unmounted', false, true),
        component('hidden', true, false),
        component('disabled', true, true, true),
        component('loading', true, true, false, true),
      ],
    }),
    invoke,
  } as unknown as FrnlFrontendApi;
  const received: Array<{ revision: string; snapshot: {
    components: Array<{ id: string; actions: string[]; realized: { mounted: boolean; visible: boolean } }>;
  }; completion?: { id: string; status: string } }> = [];
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    const body = JSON.parse(String(init?.body));
    received.push(body);
    return Response.json({ command: received.length === 1
      ? { id: 'blocked-command', revision: body.revision, componentId: 'unmounted', controlId: 'select' }
      : null });
  });
  const session = startFrnlUiSession({ api, request, allowAction: () => true, approveAction: async () => true });
  try {
    await vi.advanceTimersByTimeAsync(2_000);
    const records = Object.fromEntries(received[0].snapshot.components.map(c => [c.id, c]));
    expect(records.ready.actions).toEqual(['select']);
    for (const id of ['unmounted', 'hidden', 'disabled', 'loading']) {
      expect(records[id].actions).toEqual([]);
    }
    expect(records.unmounted.realized).toEqual({ mounted: false, visible: true });
    expect(records.hidden.realized).toEqual({ mounted: true, visible: false });
    expect(invoke).not.toHaveBeenCalled();
    expect(received[1].completion).toEqual({ id: 'blocked-command', status: 'failed' });
  } finally {
    session.stop();
    vi.useRealTimers();
  }
});

it('denies remote action advertisement and execution without a real per-command approval host', async () => {
  vi.useFakeTimers();
  const invoke=vi.fn();
  const api={inspect:()=>({
    application:{id:'app'},
    components:[{id:'menu',type:'tilesMenu',rendered:true,state:'idle',
      presentation:{disabled:false,loading:false},realized:{mounted:true,visible:true},
      controls:{select:{id:'select',kind:'event',available:true}}}],
  }),invoke} as unknown as FrnlFrontendApi;
  const snapshots:unknown[]=[];
  const request=vi.fn<typeof fetch>(async(_url,init)=>{
    if(init?.method==='DELETE')return new Response(null,{status:204});
    const value=JSON.parse(String(init?.body));
    snapshots.push(value.snapshot);
    return Response.json({command:{id:'command',revision:value.revision,componentId:'menu',controlId:'select',payload:{sensitive:'yes'}}});
  });
  const session=startFrnlUiSession({api,request,allowAction:()=>true});
  try{
    await vi.advanceTimersByTimeAsync(2000);
    expect((snapshots[0] as any).components[0].actions).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  }finally{session.stop();vi.useRealTimers();}
});

it('revalidates the live UI revision after human approval and denies stale commands',async()=>{
  vi.useFakeTimers();
  const invoke=vi.fn();
  let state='idle';
  const api={inspect:()=>({
    application:{id:'app'},
    components:[{id:'menu',type:'tilesMenu',rendered:true,state,
      presentation:{disabled:false,loading:false},realized:{mounted:true,visible:true},
      controls:{select:{id:'select',kind:'event',available:true}}}],
  }),invoke} as unknown as FrnlFrontendApi;
  const approveAction=vi.fn(async()=>{state='changed';return true});
  let firstCommand=true;
  const request=vi.fn<typeof fetch>(async(_url,init)=>{
    if(init?.method==='DELETE')return new Response(null,{status:204});
    const value=JSON.parse(String(init?.body));
    const command=firstCommand ? {id:'command',revision:value.revision,componentId:'menu',controlId:'select'} : null;
    firstCommand=false;
    return Response.json({command});
  });
  const session=startFrnlUiSession({api,request,allowAction:()=>true,approveAction});
  try{
    await vi.advanceTimersByTimeAsync(2000);
    expect(approveAction).toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  }finally{session.stop();vi.useRealTimers();}
});
