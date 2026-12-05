    public class Box
    {
        public float Left;
        public float Bottom;
        public float Width;
        public float Height;

        public bool OnScreen
        {
            get { return Width > 0f && Height > 0f && Left < Screen.width && Bottom < Screen.height && Left + Width > 0f && Bottom + Height > 0f; }
        }
    }

    private readonly Camera backdropCamera;
    private readonly Color32 backdropColor;
    private readonly Action<string> log;
    private RenderTexture texture;
    private int readX;
    private int readY;
    private int readWidth;
    private int readHeight;

    public SceneCrop(Camera backdropCamera, Color32 backdropColor, Action<string> log)
    {
        this.backdropCamera = backdropCamera;
        this.backdropColor = backdropColor;
        this.log = log;
    }

    // The sprite quad sits at the character transform plus the sprite's own offset and anchor, so
    // centering on the transform alone puts the art in the top half of the cell.
    public static Vector3 CropCenterOf(Transform character, SpriteSM sprite)
    {
        Vector3 center = character.position;
        if (sprite == null) return center;

        Vector2 anchor = (sprite.topLeft + sprite.bottomRight) * 0.5f;
        Vector3 local = sprite.offset + new Vector3(anchor.x, anchor.y, 0f);
        return center + character.TransformVector(local);
    }

    public static Camera ViewCamera()
    {
        return Camera.main != null ? Camera.main : Camera.current;
    }

    public static Box Project(Vector3 center, float halfWidth, float halfHeight)
    {
        Camera cam = ViewCamera();
        if (cam == null) return null;

        Vector3 a = cam.WorldToScreenPoint(new Vector3(center.x - halfWidth, center.y - halfHeight, center.z));
        Vector3 b = cam.WorldToScreenPoint(new Vector3(center.x + halfWidth, center.y + halfHeight, center.z));

        Box box = new Box();
        box.Left = Mathf.Min(a.x, b.x);
        box.Bottom = Mathf.Min(a.y, b.y);
        box.Width = Mathf.Abs(b.x - a.x);
        box.Height = Mathf.Abs(b.y - a.y);
        return box;
    }

    public Color32[] Read()
    {
        return ReadRegion(texture, readX, readY, readWidth, readHeight);
    }

    public static Color32[] ReadRegion(RenderTexture target, int x, int y, int width, int height)
    {
        RenderTexture previousActive = RenderTexture.active;
        Texture2D raw = new Texture2D(width, height, TextureFormat.RGBA32, false);

        try
        {
            RenderTexture.active = target;
            raw.ReadPixels(new Rect(x, y, width, height), 0, 0);
            raw.Apply();
            // GetPixels32 returns a copy, so raw can be destroyed after it
            return raw.GetPixels32();
        }
        finally
        {
            RenderTexture.active = previousActive;
            UnityEngine.Object.Destroy(raw);
        }
    }

    // ReadPixels off the backbuffer comes back as zeroed memory for seconds after a level load, and
    // whenever the window is not being presented at all, while the cameras themselves render fine.
    // So the sweep drives the render itself: every camera that draws to the screen is pointed at one
    // texture, in depth order, and each clears or composites into it exactly as it would on screen.
    public int Render(Vector3 center, int width, int height, List<Renderer> hidden)
    {
        Camera view = ViewCamera();
        if (view == null) return 0;

        float depth = view.WorldToViewportPoint(center).z;
        Vector3 low = view.ViewportToWorldPoint(new Vector3(0f, 0f, depth));
        Vector3 high = view.ViewportToWorldPoint(new Vector3(1f, 1f, depth));
        // Whole units from the followed sprite's center keep its texel centers on pixel centers, so an odd width or height sits half a unit right or up
        float left = center.x - width / 2;
        float bottom = center.y - height / 2;
        // The texture spans the screen too: image effects read the game's screen-sized buffers at the position they draw to
        int spanX = Span(left, width, low.x, high.x, out readX);
        int spanY = Span(bottom, height, low.y, high.y, out readY);
        readWidth = width;
        readHeight = height;

        Vector3 a = view.WorldToViewportPoint(new Vector3(left - readX, bottom - readY, center.z));
        Vector3 b = view.WorldToViewportPoint(new Vector3(left - readX + spanX, bottom - readY + spanY, center.z));
        Matrix4x4 crop = Matrix4x4.identity;
        crop.m00 = 1f / (b.x - a.x);
        crop.m03 = (1f - a.x - b.x) / (b.x - a.x);
        crop.m11 = 1f / (b.y - a.y);
        crop.m13 = (1f - a.y - b.y) / (b.y - a.y);

        texture = SizedTexture(texture, spanX, spanY);
        return Draw(crop, hidden);
    }

    public int RenderScreen(List<Renderer> hidden)
    {
        readX = 0;
        readY = 0;
        readWidth = Screen.width;
        readHeight = Screen.height;
        texture = SizedTexture(texture, readWidth, readHeight);
        return Draw(Matrix4x4.identity, hidden);
    }

    private int Draw(Matrix4x4 crop, List<Renderer> hidden)
    {
        List<Renderer> opaque = UnityEngine.Object.FindObjectsOfType<Renderer>().Where(r => r.enabled && r.gameObject.activeInHierarchy && r.sharedMaterial != null && r.sharedMaterial.renderQueue <= 2500).ToList();
        int[] ownOrders = opaque.Select(r => r.sortingOrder).ToArray();
        // Unity sorts the opaque queue by sorting layer and order, queue, the view depth's float exponent, shader, then the low 12 bits of the material's instance id
        // A run-time material's id falls with each one made, so its whole id draws a unit's run-time materials newest first, as the game does but for the 12-bit wrap
        int[][] sortKeys = opaque.Select((r, i) => new[] { SortingLayer.GetLayerValueFromID(r.sortingLayerID), ownOrders[i], r.sharedMaterial.renderQueue, 0, r.sharedMaterial.shader.GetInstanceID(), r.sharedMaterial.GetInstanceID() < 0 ? r.sharedMaterial.GetInstanceID() : r.sharedMaterial.GetInstanceID() & 0xFFF }).ToArray();
        Camera.CameraCallback rank = cam =>
        {
            Vector3 eye = cam.transform.position, ahead = cam.transform.forward;
            float[] depths = new float[opaque.Count];
            List<int> seen = new List<int>();
            for (int i = 0; i < opaque.Count; i++)
            {
                if (opaque[i] == null || (cam.cullingMask & (1 << opaque[i].gameObject.layer)) == 0) continue;
                depths[i] = Vector3.Dot(opaque[i].bounds.center - eye, ahead);
                sortKeys[i][3] = BitConverter.ToInt32(BitConverter.GetBytes(depths[i]), 0) >> 23;
                seen.Add(i);
            }
            seen.Sort((x, y) =>
            {
                for (int k = 0; k < sortKeys[x].Length; k++)
                {
                    if (sortKeys[x][k] != sortKeys[y][k]) return sortKeys[x][k].CompareTo(sortKeys[y][k]);
                }
                Vector3 p = opaque[x].transform.position, q = opaque[y].transform.position;
                int by = depths[y].CompareTo(depths[x]);
                if (by == 0) by = p.x.CompareTo(q.x);
                if (by == 0) by = p.y.CompareTo(q.y);
                if (by == 0) by = string.CompareOrdinal(opaque[x].name, opaque[y].name);
                return by != 0 ? by : string.CompareOrdinal(SiblingPath(opaque[x].transform), SiblingPath(opaque[y].transform));
            });
            for (int i = 0; i < seen.Count; i++) opaque[seen[i]].sortingOrder = i + 1;
        };
        Camera.onPreCull += rank;
        try
        {
            if (backdropCamera != null) return PlainBackdrop.Render(texture, backdropCamera, backdropColor, hidden, crop);

            RenderTexture previousActive = RenderTexture.active;
            try
            {
                RenderTexture.active = texture;
                GL.Clear(true, true, Color.clear);
            }
            finally
            {
                RenderTexture.active = previousActive;
            }

            List<Camera> cameras = ScreenCameras();
            for (int i = 0; i < cameras.Count; i++)
            {
                Camera cam = cameras[i];
                Matrix4x4 projection = cam.projectionMatrix;
                try
                {
                    cam.targetTexture = texture;
                    cam.projectionMatrix = crop * projection;
                    cam.Render();
                }
                catch (Exception ex)
                {
                    log("Could not render " + cam.name + ": " + ex.Message);
                }
                finally
                {
                    // Every camera in the list drew to the screen, so the target it goes back to is none
                    cam.targetTexture = null;
                    cam.ResetProjectionMatrix();
                    if (cam.projectionMatrix != projection) cam.projectionMatrix = projection;
                }
            }
            return cameras.Count;
        }
        finally
        {
            Camera.onPreCull -= rank;
            for (int i = 0; i < opaque.Count; i++)
            {
                if (opaque[i] != null) opaque[i].sortingOrder = ownOrders[i];
            }
        }
    }

    public static string SiblingPath(Transform t)
    {
        string path = "";
        for (Transform up = t; up != null; up = up.parent) path = up.GetSiblingIndex() + "/" + path;
        return path;
    }

    // The screen's own span plus one keeps the size steady while the box moves about the screen
    private static int Span(float start, int size, float screenStart, float screenEnd, out int pad)
    {
        // A value that is whole up to float error, as the screen's span is at 800x450, must not round up on some frames
        pad = Mathf.Max(0, Mathf.CeilToInt(start - screenStart - 0.01f));
        int covering = Mathf.CeilToInt(screenEnd - (start - pad) - 0.01f);
        return Mathf.Max(pad + size, Mathf.Max(covering, Mathf.CeilToInt(screenEnd - screenStart - 0.01f) + 1));
    }

    private static RenderTexture SizedTexture(RenderTexture texture, int width, int height)
    {
        if (texture != null && texture.width == width && texture.height == height) return texture;
        ReleaseTexture(texture);

        RenderTexture created = new RenderTexture(width, height, 24);
        created.Create();
        return created;
    }

    // Camera.allCameras is the enabled ones. A camera that already has a targetTexture is part of
    // the game's own pipeline — lighting, distortion, the effect passes — and is left alone: it has
    // been rendered by the game's loop already, and pointing it somewhere else would break it.
    private static List<Camera> ScreenCameras()
    {
        List<Camera> chosen = new List<Camera>();
        Camera[] all = Camera.allCameras;

        for (int i = 0; i < all.Length; i++)
        {
            if (all[i] != null && all[i].targetTexture == null) chosen.Add(all[i]);
        }

        chosen.Sort(new Comparison<Camera>(CompareByDepth));
        return chosen;
    }

    private static int CompareByDepth(Camera a, Camera b)
    {
        return a.depth.CompareTo(b.depth);
    }

    public void Release()
    {
        ReleaseTexture(texture);
        texture = null;
    }

    public static void ReleaseTexture(RenderTexture texture)
    {
        if (texture == null) return;

        if (RenderTexture.active == texture) RenderTexture.active = null;
        texture.Release();
        UnityEngine.Object.Destroy(texture);
    }
