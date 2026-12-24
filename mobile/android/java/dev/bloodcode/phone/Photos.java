package dev.bloodcode.phone;

import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.UUID;

/** The system picker grants one image. A camera gets a temporary URI to one new output
 * file. Neither operation grants this app general access to the camera or photo library. */
public final class Photos extends ContentProvider {
    private static final int ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final int MAX_BYTES = 8 << 20;
    private static File directory(Context context) { return new File(context.getCacheDir(), "pictures"); }
    private static String authority(Context context) { return context.getPackageName() + ".photos"; }

    private static File fresh(Context context, String prefix) throws IOException {
        File dir = directory(context);
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("No photo folder.");
        File file = new File(dir, prefix + UUID.randomUUID() + ".jpg");
        if (!file.createNewFile()) throw new IOException("Cannot create photo.");
        return file;
    }

    static final class Picker {
        final String thread;
        final Relay.Route route;
        final File capture;
        final Uri output;
        Picker(Context context, String thread, Relay.Route route, boolean camera) throws IOException {
            this.thread = thread;
            this.route = route;
            capture = camera ? fresh(context, "capture-") : null;
            output = camera ? new Uri.Builder().scheme("content").authority(authority(context)).appendPath(capture.getName()).build() : null;
        }
        Intent intent() {
            if (capture == null) return new Intent(Intent.ACTION_OPEN_DOCUMENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
            Intent take = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, output).addFlags(ACCESS);
            take.setClipData(ClipData.newRawUri("Picture", output));
            return take;
        }
        void release(Context context) {
            if (capture == null) return;
            context.revokeUriPermission(output, ACCESS);
            capture.delete();
        }
        File picture(Context context, Uri picked) throws IOException {
            ImageDecoder.Source source;
            if (capture != null) {
                context.revokeUriPermission(output, ACCESS);
                source = ImageDecoder.createSource(capture);
            } else {
                if (picked == null || !"content".equals(picked.getScheme()) || authority(context).equals(picked.getAuthority()))
                    throw new IOException("No picture.");
                source = ImageDecoder.createSource(context.getContentResolver(), picked);
            }
            // Decode, rotate and re-encode. No original name, location or EXIF data is uploaded.
            Bitmap bitmap = ImageDecoder.decodeBitmap(source, (decoder, info, src) -> {
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                int w = info.getSize().getWidth(), h = info.getSize().getHeight();
                int longest = Math.max(w, h);
                if (longest > 2048) decoder.setTargetSize(Math.max(1, (int) (w * 2048L / longest)), Math.max(1, (int) (h * 2048L / longest)));
            });
            File file = null;
            try {
                file = fresh(context, "chosen-");
                try (FileOutputStream stream = new FileOutputStream(file)) {
                    if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 90, stream)) throw new IOException("Unable to save photo.");
                }
                if (file.length() < 1 || file.length() > MAX_BYTES) throw new IOException("Photo too large.");
                return file;
            } catch (IOException | RuntimeException e) {
                if (file != null) file.delete();
                throw e;
            } finally { bitmap.recycle(); }
        }
    }

    private static File chosen(Context context, String path) throws IOException {
        File file = new File(path);
        File folder = directory(context);
        // Android can expose the same private cache under two equivalent user-0 paths.
        // Resolve its parent independently so a symlink can never redirect one attachment.
        if (!file.getName().matches("chosen-[a-f0-9-]{36}\\.jpg") || !folder.equals(file.getParentFile())
            || !new File(folder.getCanonicalFile(), file.getName()).equals(file.getCanonicalFile())) throw new IOException("Unknown attachment.");
        return file;
    }

    static byte[] read(Context context, String path) throws IOException {
        File file = chosen(context, path);
        long size = file.length();
        if (size < 1 || size > MAX_BYTES) throw new IOException("No picture.");
        byte[] data = new byte[(int) size];
        try (DataInputStream in = new DataInputStream(new FileInputStream(file))) { in.readFully(data); }
        return data;
    }

    static void drop(Context context, String path) {
        try { chosen(context, path).delete(); } catch (IOException ignored) { }
    }

    static void clear(Context context) {
        File[] files = directory(context).listFiles();
        if (files != null) for (File file : files) file.delete();
    }

    // Only the camera output can ever be opened through a granted content URI.
    private File target(Uri uri) throws FileNotFoundException {
        Context c = getContext();
        if (c == null || !authority(c).equals(uri.getAuthority()) || uri.getPathSegments().size() != 1
            || !uri.getLastPathSegment().matches("capture-[a-f0-9-]{36}\\.jpg")) throw new FileNotFoundException();
        File file = new File(directory(c), uri.getLastPathSegment());
        if (!file.isFile()) throw new FileNotFoundException();
        return file;
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        int flags = switch (mode) {
            case "r" -> ParcelFileDescriptor.MODE_READ_ONLY;
            case "w", "wt" -> ParcelFileDescriptor.MODE_WRITE_ONLY | ParcelFileDescriptor.MODE_TRUNCATE;
            case "rw" -> ParcelFileDescriptor.MODE_READ_WRITE;
            case "rwt" -> ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_TRUNCATE;
            default -> throw new FileNotFoundException();
        };
        return ParcelFileDescriptor.open(target(uri), flags);
    }

    @Override public Cursor query(Uri uri, String[] columns, String where, String[] args, String order) {
        try {
            File file = target(uri);
            if (columns == null) columns = new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };
            MatrixCursor c = new MatrixCursor(columns);
            MatrixCursor.RowBuilder row = c.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add("Picture.jpg");
                else if (OpenableColumns.SIZE.equals(column)) row.add(file.length());
                else row.add(null);
            }
            return c;
        } catch (FileNotFoundException e) { return null; }
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
