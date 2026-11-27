    public class Box
    {
        public float Left;
        public float Bottom;
        public float Width;
        public float Height;
        public int ReadX;
        public int ReadY;
        public int ReadW;
        public int ReadH;

        public bool OnScreen
        {
            get { return ReadW > 0 && ReadH > 0 && Width > 0f && Height > 0f; }
        }
    }

    private readonly Camera backdropCamera;
    private readonly Color32 backdropColor;
    private readonly Action<string> log;
    private RenderTexture texture;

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

    public static Box Project(Vector3 center, float halfWidth, float halfHeight)
    {
        Camera cam = Camera.main;
        if (cam == null) cam = Camera.current;
        if (cam == null) return null;

        Vector3 a = cam.WorldToScreenPoint(new Vector3(center.x - halfWidth, center.y - halfHeight, center.z));
        Vector3 b = cam.WorldToScreenPoint(new Vector3(center.x + halfWidth, center.y + halfHeight, center.z));

        Box box = new Box();
        box.Left = Mathf.Min(a.x, b.x);
        box.Bottom = Mathf.Min(a.y, b.y);
        box.Width = Mathf.Abs(b.x - a.x);
        box.Height = Mathf.Abs(b.y - a.y);

        box.ReadX = Mathf.Clamp(Mathf.FloorToInt(box.Left), 0, Screen.width);
        box.ReadY = Mathf.Clamp(Mathf.FloorToInt(box.Bottom), 0, Screen.height);
        box.ReadW = Mathf.Clamp(Mathf.CeilToInt(box.Left + box.Width), 0, Screen.width) - box.ReadX;
        box.ReadH = Mathf.Clamp(Mathf.CeilToInt(box.Bottom + box.Height), 0, Screen.height) - box.ReadY;
        return box;
    }

    public Color32[] Read(Box box)
    {
        return ReadRegion(texture, box.ReadX, box.ReadY, box.ReadW, box.ReadH);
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

    public static void Resample(Color32[] source, Box box, Color32[] pixels, int width, int height)
    {
        // Screen space and Texture2D space are both bottom-left origin, so the strip comes out upright
        for (int y = 0; y < height; y++)
        {
            int sy = Mathf.FloorToInt(box.Bottom + (y + 0.5f) * box.Height / height) - box.ReadY;
            if (sy < 0 || sy >= box.ReadH) continue;

            for (int x = 0; x < width; x++)
            {
                int sx = Mathf.FloorToInt(box.Left + (x + 0.5f) * box.Width / width) - box.ReadX;
                if (sx < 0 || sx >= box.ReadW) continue;
                pixels[y * width + x] = source[sy * box.ReadW + sx];
            }
        }
    }

    // ReadPixels off the backbuffer comes back as zeroed memory for seconds after a level load, and
    // whenever the window is not being presented at all, while the cameras themselves render fine.
    // So the sweep drives the render itself: every camera that draws to the screen is pointed at one
    // texture, in depth order, and each clears or composites into it exactly as it would on screen.
    public int RenderScene(List<Renderer> hidden)
    {
        texture = ScreenSizedTexture(texture);
        if (backdropCamera != null) return PlainBackdrop.Render(texture, backdropCamera, backdropColor, hidden);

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
            try
            {
                cam.targetTexture = texture;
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
            }
        }
        return cameras.Count;
    }

    private static RenderTexture ScreenSizedTexture(RenderTexture texture)
    {
        if (texture != null && texture.width == Screen.width && texture.height == Screen.height) return texture;
        ReleaseTexture(texture);

        RenderTexture created = new RenderTexture(Mathf.Max(1, Screen.width), Mathf.Max(1, Screen.height), 24);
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
