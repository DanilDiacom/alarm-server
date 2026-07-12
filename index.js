const express = require('express');
const admin = require('firebase-admin');

const app = express();
app.use(express.json());

// Инициализируем Firebase Admin
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
delete serviceAccount.universe_domain;

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
});

const db = admin.firestore();
const messaging = admin.messaging();

// Endpoint который вызывает cron-job.org каждую минуту
app.get('/check-alarms', async (req, res) => {
  const secret = req.headers['x-secret'];
  if (secret !== process.env.SECRET_KEY) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const now = new Date();
    const oneMinuteLater = new Date(now.getTime() + 60 * 1000);

    console.log(`Checking alarms at ${now.toISOString()}`);

    const usersSnapshot = await db.collection('users').get();
    let fired = 0;

    for (const userDoc of usersSnapshot.docs) {
      const userData = userDoc.data();
      const fcmToken = userData.fcmToken;
      if (!fcmToken) continue;

      // Простой запрос без составного индекса
      const alarmsSnapshot = await db
        .collection('users')
        .doc(userDoc.id)
        .collection('alarms')
        .where('isEnabled', '==', true)
        .get();

      for (const alarmDoc of alarmsSnapshot.docs) {
        const alarm = alarmDoc.data();
        
        // Проверяем в коде
        if (alarm.fired === true) continue;
        if (!alarm.nextRing) continue;
        
        const nextRing = alarm.nextRing.toDate();
        if (nextRing < now || nextRing > oneMinuteLater) continue;

        console.log(`Firing alarm ${alarm.id} for user ${userDoc.id}`);

        try {
          await messaging.send({
            token: fcmToken,
            data: {
              type: 'alarm',
              alarmId: alarm.id.toString(),
              gameName: alarm.gameName || '',
              repeatCount: alarm.repeatCount.toString(),
              melody: alarm.melody || 'default',
            },
            apns: {
              headers: {
                'apns-priority': '10',
                'apns-push-type': 'background',
              },
              payload: {
                aps: {
                  'content-available': 1,
                  sound: 'default',
                },
              },
            },
          });

          await alarmDoc.ref.update({ fired: true });
          fired++;
          console.log(`FCM sent for alarm ${alarm.id}`);
        } catch (err) {
          console.error(`FCM error for alarm ${alarm.id}:`, err.message);
        }
      }
    }

    res.json({ success: true, fired, checkedAt: now.toISOString() });
  } catch (err) {
    console.error('Error checking alarms:', err);
    res.status(500).json({ error: err.message });
  }
});

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Alarm server running on port ${PORT}`);
});
