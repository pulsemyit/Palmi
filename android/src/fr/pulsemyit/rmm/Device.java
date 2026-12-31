package fr.pulsemyit.rmm;

import android.Manifest;
import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.provider.Settings;
import android.util.Log;
import java.util.Arrays;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Description du téléphone remise au cœur (nom annoncé, inventaire réduit : modèle, version
 * d'Android, batterie, stockage, réseau, correctif de sécurité, applications installées) et affichée
 * sur l'accueil (3b, sans les applications).
 */
final class Device {
    private static final String TAG = "RmmAgent";

    final String name;
    final int batteryPercent;
    final boolean charging;
    final long storageTotal;
    final long storageFree;
    /** « wifi », « cellular », « ethernet », « other » ou null (hors ligne). */
    final String network;

    private Device(Context context) {
        name = deviceName(context);
        Intent status = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (status != null) {
            int level = status.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
            int scale = status.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            batteryPercent = level < 0 || scale <= 0 ? -1 : Math.round(100f * level / scale);
            charging = status.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
        } else {
            batteryPercent = -1;
            charging = false;
        }
        StatFs fs = new StatFs(Environment.getDataDirectory().getPath());
        storageTotal = fs.getTotalBytes();
        storageFree = fs.getAvailableBytes();
        network = network(context);
    }

    static Device read(Context context) {
        return new Device(context);
    }

    static String deviceName(Context context) {
        String name = Settings.Global.getString(context.getContentResolver(), Settings.Global.DEVICE_NAME);
        return name == null || name.trim().isEmpty() ? Build.MODEL : name;
    }

    private static String network(Context context) {
        ConnectivityManager cm = context.getSystemService(ConnectivityManager.class);
        NetworkCapabilities caps = cm == null ? null : cm.getNetworkCapabilities(cm.getActiveNetwork());
        if (caps == null) {
            return null;
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
            return "wifi";
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) {
            return "cellular";
        }
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
            return "ethernet";
        }
        return "other";
    }

    /** Lit l'état du téléphone et le remet au cœur. */
    static void publish(Context context) {
        try {
            Native.setDeviceInfo(read(context).toJson(context).toString());
        } catch (JSONException | RuntimeException e) {
            Log.w(TAG, "description du téléphone non transmise", e);
        }
    }

    JSONObject toJson(Context context) throws JSONException {
        JSONObject json = new JSONObject();
        json.put("manufacturer", Build.MANUFACTURER);
        json.put("model", Build.MODEL);
        json.put("device_name", name);
        json.put("release", Build.VERSION.RELEASE);
        json.put("sdk", Build.VERSION.SDK_INT);
        json.put("build", Build.DISPLAY);
        json.put("security_patch", Build.VERSION.SECURITY_PATCH);
        json.put("soc", Build.VERSION.SDK_INT >= 31 && !Build.SOC_MODEL.equals(Build.UNKNOWN)
                ? Build.SOC_MODEL : Build.HARDWARE);
        json.put("cpu_cores", Runtime.getRuntime().availableProcessors());
        ActivityManager am = context.getSystemService(ActivityManager.class);
        if (am != null) {
            ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
            am.getMemoryInfo(memory);
            json.put("memory_bytes", memory.totalMem);
        }
        json.put("storage_total_bytes", storageTotal);
        json.put("storage_free_bytes", storageFree);
        if (batteryPercent >= 0) {
            json.put("battery_percent", batteryPercent);
            json.put("charging", charging);
        }
        if (network != null) {
            json.put("network", network);
        }
        try {
            json.put("apps", apps(context));
        } catch (PackageManager.NameNotFoundException | RuntimeException e) {
            Log.w(TAG, "applications installées non lues", e);
        }
        return json;
    }

    /**
     * Paquets installés, bruts : le cœur choisit ceux qu'il inventorie. Sans la permission
     * QUERY_ALL_PACKAGES au manifeste (version Google Play), Android n'en montre qu'une partie :
     * aucun n'est envoyé.
     */
    private static JSONArray apps(Context context)
            throws JSONException, PackageManager.NameNotFoundException {
        PackageManager pm = context.getPackageManager();
        JSONArray apps = new JSONArray();
        String[] declared = pm.getPackageInfo(context.getPackageName(), PackageManager.GET_PERMISSIONS)
                .requestedPermissions;
        if (declared == null
                || !Arrays.asList(declared).contains(Manifest.permission.QUERY_ALL_PACKAGES)) {
            return apps;
        }
        for (PackageInfo info : pm.getInstalledPackages(0)) {
            ApplicationInfo app = info.applicationInfo;
            if (app == null) {
                continue;
            }
            boolean system = (app.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            boolean updated = (app.flags & ApplicationInfo.FLAG_UPDATED_SYSTEM_APP) != 0;
            JSONObject json = new JSONObject();
            json.put("package", info.packageName);
            json.put("version", info.versionName);
            json.put("system", system);
            json.put("updated", updated);
            // Lire un nom ouvre l'APK : inutile pour ceux que le cœur écarte.
            if (!system || updated) {
                json.put("label", app.loadLabel(pm).toString());
            }
            apps.put(json);
        }
        return apps;
    }

    /** Correctif de sécurité de plus de 90 jours : tuile orange sur l'accueil. */
    static boolean patchIsOld() {
        try {
            java.util.Date patch = new java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT)
                    .parse(Build.VERSION.SECURITY_PATCH);
            return patch != null && System.currentTimeMillis() - patch.getTime() > 90L * 86_400_000L;
        } catch (java.text.ParseException e) {
            return false;
        }
    }
}
