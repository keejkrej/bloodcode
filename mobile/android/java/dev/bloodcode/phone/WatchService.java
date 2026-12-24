package dev.bloodcode.phone;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

/** Started explicitly from Agent updates. No boot receiver, periodic alarm, or third-party
 * push service. Android can restart this service and the application restores the account. */
public final class WatchService extends Service {
    private Phone phone;
    private boolean running;

    @Override public void onCreate() {
        super.onCreate();
        phone = (Phone) getApplication();
        if (!phone.wantsUpdates()) { stopSelf(); return; }
        try {
            startForeground(Alerts.SERVICE_ID, phone.alerts.ongoing());
            running = true;
            phone.listening(true);
        } catch (RuntimeException e) {
            phone.updatesOff("Android could not start agent updates.");
            stopSelf();
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (!running || !phone.wantsUpdates()) { stopSelf(); return START_NOT_STICKY; }
        if (intent != null && Alerts.STOP.equals(intent.getAction())) {
            phone.updatesOff("");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null && Alerts.REPLY.equals(intent.getAction())) phone.alerts.reply(phone, intent);
        return START_STICKY;
    }

    @Override public void onDestroy() {
        if (running) phone.listening(false);
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
