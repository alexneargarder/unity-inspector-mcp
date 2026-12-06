import './support/session.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { OPAQUE_ORDER_LET_CODE, OPAQUE_ORDER_RESIDENT_SLOT, classSource } = await import('../lib/script-include.js');

const tool = (name) => spawnSync('which', [name], { encoding: 'utf-8' }).status === 0;
const mono = tool('mono') && tool('mcs');

const ENGINE = `namespace UnityEngine
{
    public class Object
    {
        public static readonly List<Object> All = new List<Object>();
        public string name;
        public int id;
        public int GetInstanceID() { return id; }
        public static T[] FindObjectsOfType<T>() where T : Object { return All.OfType<T>().ToArray(); }
    }
    public struct Vector3
    {
        public float x, y, z;
        public Vector3(float x, float y, float z) { this.x = x; this.y = y; this.z = z; }
        public static Vector3 operator -(Vector3 a, Vector3 b) { return new Vector3(a.x - b.x, a.y - b.y, a.z - b.z); }
        public static float Dot(Vector3 a, Vector3 b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    }
    public struct Bounds { public Vector3 center; }
    public class Shader : Object { }
    public class Material : Object { public int renderQueue = 2000; public Shader shader; }
    public class GameObject : Object { public bool activeInHierarchy = true; public int layer; }
    public class Transform : Object
    {
        public Vector3 position;
        public Vector3 forward = new Vector3(0f, 0f, 1f);
        public Transform parent;
        public int siblingIndex;
        public int GetSiblingIndex() { return siblingIndex; }
    }
    public class Component : Object { public GameObject gameObject = new GameObject(); public Transform transform = new Transform(); }
    public class Renderer : Component { public bool enabled = true; public Material sharedMaterial; public int sortingOrder; public int sortingLayerID; public Bounds bounds; }
    public class Camera : Component
    {
        public delegate void CameraCallback(Camera cam);
        public static CameraCallback onPreCull;
        public static CameraCallback onPostRender;
        public int cullingMask = -1;
        public object targetTexture;
    }
    public static class SortingLayer { public static int GetLayerValueFromID(int id) { return id; } }
    public static class Time { public static int frameCount = 1; }
}
namespace Unity_Inspector_Mod
{
    public static class Lockstep
    {
        public static bool stepping;
        public static bool held;
        private static volatile int generation;
        public static bool Stepping { get { return stepping; } }
        public static bool Held { get { return held; } }
        public static void Again() { generation++; }
    }
}
`;

const harness = (copies) => `using System;
using System.Collections.Generic;
using System.Linq;
using UnityEngine;
${ENGINE}
${copies}
public static class Harness
{
    static List<Renderer> drawn = new List<Renderer>();
    static Shader shader = new Shader { id = 1 };
    static Renderer Add(string name, float x, float y, float z, int order, int material, int layer = 0, int queue = 2000, Transform parent = null, int sibling = 0, Shader drawnBy = null)
    {
        Renderer r = new Renderer { name = name, sortingOrder = order, sharedMaterial = new Material { id = material, renderQueue = queue, shader = drawnBy ?? shader } };
        r.gameObject.layer = layer;
        r.transform.position = new Vector3(x, y, z);
        r.transform.parent = parent;
        r.transform.siblingIndex = sibling;
        r.bounds = new Bounds { center = new Vector3(x, y, z) };
        UnityEngine.Object.All.Add(r);
        drawn.Add(r);
        return r;
    }
    static string Orders() { return string.Join(" ", drawn.Select(r => r.name + "=" + r.sortingOrder).ToArray()); }
    static string Draw(Camera cam) { return string.Join(" ", drawn.Where(r => (cam.cullingMask & (1 << r.gameObject.layer)) != 0).OrderBy(r => r.sortingOrder).Select(r => r.name).ToArray()); }
    static string Render(Camera cam)
    {
        if (Camera.onPreCull != null) Camera.onPreCull(cam);
        string seen = Draw(cam);
        if (Camera.onPostRender != null) Camera.onPostRender(cam);
        return seen + " | after " + Orders();
    }
    static string Subscribed()
    {
        Delegate[] pre = Camera.onPreCull == null ? new Delegate[0] : Camera.onPreCull.GetInvocationList();
        Delegate[] post = Camera.onPostRender == null ? new Delegate[0] : Camera.onPostRender.GetInvocationList();
        return pre.Length + "/" + post.Length + " " + string.Join(",", pre.Select(d => d.Method.DeclaringType.DeclaringType.Name).ToArray());
    }
    public static void Main()
    {
        Transform up = new Transform { siblingIndex = 0 };
        Transform other = new Transform { siblingIndex = 1 };
        Add("front", 0f, 0f, 6f, 0, 7);
        Add("rear", 0f, 0f, 7f, 0, 7);
        Add("right", 2f, 0f, 5f, 1, 7);
        Add("left", 1f, 0f, 5f, 1, 7);
        Add("high", 1f, 1f, 5f, 1, 7);
        Add("b", 3f, 0f, 5f, 1, 7);
        Add("a", 3f, 0f, 5f, 1, 7);
        Add("second", 4f, 0f, 5f, 1, 7, 0, 2000, other);
        Add("second", 4f, 0f, 5f, 1, 7, 0, 2000, up);
        Add("asset50", 0f, 0f, 5f, 2, 50);
        Add("asset4100", 0f, 0f, 5f, 2, 4100);
        Add("made8000", 0f, 0f, 5f, 2, -8000);
        Add("made8200", 0f, 0f, 5f, 2, -8200);
        Add("hidden", 0f, 0f, 5f, 2, 7, 5);
        Add("behind", 0f, 0f, 5f, -300, 7);
        Add("madeshader", 0f, 0f, 5f, 2, 50, 0, 2000, null, 0, new Shader { id = -40 });
        Add("glass", 0f, 0f, 5f, 0, 7, 0, 3000);
        Renderer off = Add("off", 0f, 0f, 5f, 0, 7);
        off.enabled = false;
        Camera screen = new Camera { cullingMask = ~(1 << 5) };
        Camera texture = new Camera { cullingMask = ~(1 << 5), targetTexture = new object() };

        CopyA.OpaqueOrder order = new CopyA.OpaqueOrder();
        order.Rank(screen);
        Console.WriteLine("crop: " + Draw(screen));
        Console.WriteLine("crop orders: " + Orders());
        order.PutBack();
        Console.WriteLine("crop back: " + Orders());

        CopyA.OpaqueOrder.Hold(false);
        Console.WriteLine("let with no resident: " + Subscribed());
        Console.WriteLine("ungated: " + Render(screen));
        Unity_Inspector_Mod.Lockstep.stepping = true;
        CopyA.OpaqueOrder.Hold(true);
        Console.WriteLine("held: " + Subscribed() + " slot " + ((Type)((object[])AppDomain.CurrentDomain.GetData("${OPAQUE_ORDER_RESIDENT_SLOT}"))[1]).DeclaringType.Name);
        Console.WriteLine("screen: " + Render(screen));
        Console.WriteLine("texture: " + Render(texture));
        Unity_Inspector_Mod.Lockstep.stepping = false;
        Console.WriteLine("running free: " + Render(screen));
        Unity_Inspector_Mod.Lockstep.stepping = true;
        Unity_Inspector_Mod.Lockstep.Again();
        Console.WriteLine("another lockstep: " + Render(screen));
        CopyA.OpaqueOrder.Hold(true);
        Console.WriteLine("held again: " + Render(screen));
        int[] drawing = CopyA.OpaqueOrder.Drawing();
        drawing[0]++;
        Console.WriteLine("crop drawing: " + Render(screen));
        drawing[0]--;

        Camera wide = new Camera { cullingMask = -1 };
        Camera.onPreCull(screen);
        Camera.onPreCull(wide);
        Console.WriteLine("nested inner: " + Draw(wide));
        Camera.onPostRender(wide);
        Console.WriteLine("nested outer: " + Draw(screen));
        Camera.onPostRender(screen);
        Console.WriteLine("nested after: " + Orders());

        Camera.onPreCull(screen);
        UnityEngine.Time.frameCount++;
        Camera.onPreCull(wide);
        Console.WriteLine("missed end: " + Draw(wide));
        Camera.onPostRender(wide);
        Console.WriteLine("missed end after: " + Orders());

        Camera.onPreCull(screen);
        CopyB.OpaqueOrder.Hold(false);
        Console.WriteLine("let mid-render: " + Orders());
        Camera.onPostRender(screen);
        Console.WriteLine("let after: " + Orders());
        Console.WriteLine("let: " + Render(screen));

        CopyB.OpaqueOrder.Hold(true);
        Console.WriteLine("same hash: " + Subscribed());
        Render(screen);
        Renderer late = Add("late", 0f, 0f, 5f, 0, 7);
        Renderer front = drawn.First(r => r.name == "front");
        front.sortingOrder = 40;
        Console.WriteLine("same frame running: " + Render(screen));
        front.sortingOrder = 40;
        Unity_Inspector_Mod.Lockstep.held = true;
        Console.WriteLine("same frame waiting: " + Render(screen));
        Unity_Inspector_Mod.Lockstep.held = false;
        drawn.Remove(late);
        UnityEngine.Object.All.Remove(late);
        front.sortingOrder = 0;
        UnityEngine.Time.frameCount++;
        Camera.onPreCull(screen);
        CopyC.OpaqueOrder.Hold(true);
        Console.WriteLine("other hash: " + Subscribed() + " slot " + ((Type)((object[])AppDomain.CurrentDomain.GetData("${OPAQUE_ORDER_RESIDENT_SLOT}"))[1]).DeclaringType.Name + " orders " + Orders());
        Console.WriteLine("other hash screen: " + Render(screen));
        ${OPAQUE_ORDER_LET_CODE}
        Console.WriteLine("let code: " + Render(screen));
    }
}
`;

test('the opaque order ranks by Unity\'s keys with whole ids for run-time materials and ties broken farther first, then by position, name and sibling path, and the held-frame hook ranks every camera only while its gate is on and its lockstep steps', { skip: mono ? false : 'needs mono and mcs' }, (t) => {
  const source = classSource('OpaqueOrder');
  const hash = /SourceHash = "([0-9a-f]{16})"/.exec(source)[1];
  const copies = ['CopyA', 'CopyB'].map((name) => `public class ${name}\n{\n${source}}\n`).join('')
    + `public class CopyC\n{\n${source.replace(hash, 'another-hash')}}\n`;
  const dir = mkdtempSync(join(tmpdir(), 'opaque-order-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'harness.cs'), harness(copies));
  const run = (command, args) => {
    const result = spawnSync(command, args, { cwd: dir, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}${result.stderr}`);
    return result.stdout;
  };
  run('mcs', ['-r:System.Core.dll', '-nowarn:414,169,649', `-out:${join(dir, 'harness.exe')}`, join(dir, 'harness.cs')]);
  const lines = Object.fromEntries(run('mono', [join(dir, 'harness.exe')]).trim().split('\n').map((line) => line.split(': ')));
  const own = 'front=0 rear=0 right=1 left=1 high=1 b=1 a=1 second=1 second=1 asset50=2 asset4100=2 made8000=2 made8200=2 hidden=2 behind=-300 madeshader=2 glass=0 off=0';
  const unranked = 'behind front rear glass off right left high b a second second asset50 asset4100 made8000 made8200 madeshader';
  const order = 'glass off behind rear front left high right a b second second madeshader made8200 made8000 asset4100 asset50';
  const held = `${order} | after ${own}`;
  const free = `${unranked} | after ${own}`;

  assert.equal(lines.crop, order, 'by sorting order, a negative one included; at one depth exponent farther first, then x, y, name and sibling path; by shader, a run-time one included; a run-time material by its whole id, ahead of an asset one by its id\'s low 12 bits');
  assert.equal(lines['crop orders'], 'front=3 rear=2 right=6 left=4 high=5 b=8 a=7 second=10 second=9 asset50=15 asset4100=14 made8000=13 made8200=12 hidden=2 behind=1 madeshader=11 glass=0 off=0',
    'a renderer the camera does not see, a disabled one and a transparent-queue one keep their own order');
  assert.equal(lines['crop back'], own);
  assert.equal(lines['let with no resident'], '0/0 ', 'closing a gate never opened installs nothing');
  assert.equal(lines.ungated, free, 'with the gate never opened a render draws in the game\'s own order');
  assert.equal(lines.held, '1/1 CopyA slot CopyA');
  assert.equal(lines.screen, held, 'a held camera draws ranked and its renderers get their own orders back once it has rendered');
  assert.equal(lines.texture, held, 'a render-texture camera is ranked as well');
  assert.equal(lines['running free'], free, 'a lockstep running free is not held');
  assert.equal(lines['another lockstep'], free, 'a lockstep begun again since the gate opened is not this run\'s');
  assert.equal(lines['held again'], held);
  assert.equal(lines['crop drawing'], free, 'a crop render ranks its own cameras, so the hook leaves them');
  assert.equal(lines['nested inner'], 'glass off behind rear front left high right a b second second madeshader made8200 made8000 asset4100 hidden asset50');
  assert.equal(lines['nested outer'], order, 'a camera rendered inside another gives the outer one its ranking back');
  assert.equal(lines['nested after'], own);
  assert.equal(lines['missed end'], lines['nested inner']);
  assert.equal(lines['missed end after'], own, 'a frame whose render never ended is put back before the next frame ranks');
  assert.equal(lines['let mid-render'], own, 'closing the gate mid-render puts every order back');
  assert.equal(lines['let after'], own);
  assert.equal(lines.let, free);
  assert.equal(lines['same hash'], '1/1 CopyA', 'a copy of the same hash forwards to the resident and installs nothing of its own');
  assert.equal(lines['same frame running'], `glass off late behind rear front left high right a b second second madeshader made8200 made8000 asset4100 asset50 | after ${own} late=0`,
    'a render in the frame\'s own run of renders ranks from the frame\'s collection');
  assert.equal(lines['same frame waiting'], `glass off behind rear late left high right a b second second madeshader made8200 made8000 asset4100 asset50 front | after ${own.replace('front=0', 'front=40')} late=0`,
    'a render started while the game waits at the frame\'s end collects again: a renderer made since is ranked and an order set since is kept');
  assert.equal(lines['other hash'], `1/1 CopyC slot CopyC orders ${own}`, 'a copy of another hash puts the resident\'s orders back and takes its callbacks out');
  assert.equal(lines['other hash screen'], held);
  assert.equal(lines['let code'], free, 'the server\'s let code closes the gate');
});
