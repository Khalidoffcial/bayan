const bcrypt = require('bcrypt');
const { db, ref, set, get, update, query, equalTo, orderByChild } = require('./firebase');

// تشفير كلمة المرور
async function hashPassword(password) {
    const saltRounds = 10;
    return await bcrypt.hash(password, saltRounds);
}

// التحقق من كلمة المرور
async function verifyPassword(password, hash) {
    if (password === hash) {
        return true;
    }
    return await bcrypt.compare(password, hash);
}

// تسجيل الدخول

async function login_user(identifierUser, password) {
    try {
        // const db = getDatabase();

        // الاستعلام عن الحقول المختلفة
        const userQueryname = query(ref(db, 'user_data/Profile'), orderByChild('F_user'), equalTo(identifierUser));
        const userQueryname2 = query(ref(db, 'user_data/Profile'), orderByChild('S_user'), equalTo(identifierUser));
        const userQueryId = query(ref(db, 'user_data/Profile'), orderByChild('Id_user'), equalTo(identifierUser));

        // تنفيذ الاستعلامات
        const [snapshotName, snapshotId, snapshotName2] = await Promise.all([
            get(userQueryname),
            get(userQueryname2),
            get(userQueryId),
        ]);

        let userData = null;

        // التحقق من النتائج
        if (snapshotName.exists()) {
            userData = Object.values(snapshotName.val())[0];
        } else if (snapshotId.exists()) {
            userData = Object.values(snapshotId.val())[0];
        } else if (snapshotName2.exists()) {
            userData = Object.values(snapshotName2.val())[0];
        }

        if (!userData) {
            throw new Error("There seems to be a registration error. Please try again.");
        }
        if (password.length === 60) {
            if (userData.psw === password) {
                return userData;
            } else {
                throw new Error("There seems to be a registration error. Please try again.");
            }
        } else {
            // تحقق من كلمة المرور (التشفير)
            const passwordMatch = await verifyPassword(password, userData.psw);
            if (!passwordMatch) {
                throw new Error("There seems to be a registration error. Please try again.");
            }

            // SECURITY (Phase 1): never log the user record (contains psw).
            return userData;
        }


    } catch (error) {
        console.error("Error during login:", error.message);
        throw error;
    }
}


// التحقق من الاسم الأول والثاني وكلمة المرور
async function logup_user_check_fsp(first_name, second_name, password) {
    try {
        const userQuery = query(ref(db, "user_data/Profile"), orderByChild('S_user'), equalTo(second_name));
        const snapshot = await get(userQuery);

        if (snapshot.exists()) {
            const userData = Object.values(snapshot.val())[0];
            const passwordMatch = await verifyPassword(password, userData.psw);
            return passwordMatch && userData.F_user === first_name;
        } else {
            return false;
        }
    } catch (error) {
        console.error("this err4" + error)
        throw error;
    }
}



const defaultSettings = {
  appearance: {
    theme: "light",
    fontSize: "medium",
    fontFamily: "Zain",
    language: "en",
    direction: "ltr",
    primaryColor: "#4A7DFF",
  },

  profile: {
    name: "",
    username: "",
    email: "",
    avatar: null,
  },

  notifications: {
    likes: true,
    comments: true,
    followers: true,
    newArticles: false,
    newIdeas: true,
    emailNotifications: false,
  },

  reading: {
    focusMode: false,
    hideLikeCounts: false,
    hideNotificationsWhileReading: true,
    minimalUI: false,
    autoReadingMode: false,
    readingGoal: 30,
  },

  creator: {
    allowComments: true,
    showAnalytics: true,
    publicAuthorProfile: true,
    allowMessages: false,
  },

  updatedAt: null,
};


// إدخال بيانات المستخدم
async function logup_user_Insert(first_name, second_name, email, uid, id_user, password) {
    try {
        const hashedPassword = await hashPassword(password);
const newUser = {
    F_user: first_name,
    S_user: second_name,
    email,
    uid,
    Id_user: id_user,
    psw: hashedPassword,

    Bio: "",

    followers: {},
    following: {},
    IdPoster: {},

    settings: {
        ...defaultSettings
    }
};

        await set(ref(db, `user_data/Profile/${id_user}`), newUser);
        return newUser;
    } catch (error) {
        console.error("This err3" + error)
        throw error;
    }
}


async function logup_user_Insert_Name(name, username, password) {
    try {
        const userQuery = query(ref(db, 'user_data/Profile'), orderByChild('S_user'), equalTo(username));
        const snapshot = await get(userQuery);

        if (!snapshot.exists()) throw new Error('User not found');

        const userId = Object.keys(snapshot.val())[0];
        const userData = snapshot.val()[userId];

        const passwordMatch = await verifyPassword(password, userData.psw);
        if (!passwordMatch) throw new Error('Invalid password');

        if (typeof(name) === "undefined") {
            return error;
        }
        // تحديث البيانات
        await update(ref(db, `user_data/Profile/${userId}`), { F_user: name });

        // جلب القيمه المحدثه بعد التحديث
        const updatedSnapshot = await get(ref(db, `user_data/Profile/${userId}`));
        const updatedData = updatedSnapshot.val();

        return updatedData // هنا ترجع البيانات بعد التحديث
        ;
    } catch (error) {
        console.error("Error updating bio:", error.message);
        throw error;
    }
}

async function logup_user_Insert_BIO(Bio, username, password) {
    try {
        const userQuery = query(ref(db, 'user_data/Profile'), orderByChild('S_user'), equalTo(username));
        const snapshot = await get(userQuery);

        if (!snapshot.exists()) throw new Error('User not found');

        const userId = Object.keys(snapshot.val())[0];
        const userData = snapshot.val()[userId];

        const passwordMatch = await verifyPassword(password, userData.psw);
        if (!passwordMatch) throw new Error('Invalid password');

        if (typeof(Bio) === "undefined") {
            return error;
        }

        // تحديث البيانات
        await update(ref(db, `user_data/Profile/${userId}`), { Bio });

        // جلب القيمه المحدثه بعد التحديث
        const updatedSnapshot = await get(ref(db, `user_data/Profile/${userId}`));
        const updatedData = updatedSnapshot.val();

        return updatedData // هنا ترجع البيانات بعد التحديث
        ;
    } catch (error) {
        console.error("Error updating bio:", error.message);
        throw error;
    }
}

async function logup_user_Insert_ImgProfile(imgProfile, username, password) {
    try {
        const userQuery = query(ref(db, 'user_data/Profile'), orderByChild('S_user'), equalTo(username));
        const snapshot = await get(userQuery);

        if (snapshot.exists()) {
            const userId = Object.keys(snapshot.val())[0]; // الحصول على معرف المستخدم
            const userData = snapshot.val()[userId];

            const passwordMatch = await verifyPassword(password, userData.psw);
            if (passwordMatch) {


                await update(ref(db, `user_data/Profile/${userId}`), { imgProfile });

                // جلب القيمه المحدثه بعد التحديث
                const updatedSnapshot = await get(ref(db, `user_data/Profile/${userId}`));
                const updatedData = updatedSnapshot.val();

                return updatedData // هنا ترجع البيانات بعد التحديث

            } else {
                throw new Error('Invalid password');
            }
        } else {
            throw new Error('User not found');
        }
    } catch (error) {
        throw error;
    }
}

async function updateUserToInsertInteresting(idUser, updates) {
    const articleRef = ref(db, `user_data/Profile/${idUser}`);
    try {
        const updatedUser = await findbyID(idUser);
        updatedUser.interesting = updates;

        await update(articleRef, updatedUser);
        console.log('Article updated successfully');
    } catch (error) {
        console.error('Error updating article:', error);
    }
}

// SECURITY (Phase 1): direct-by-id profile mutators. The legacy *ByPassword
// functions authenticated profile edits by comparing a bcrypt hash that used
// to travel inside the JWT — that side-channel is retired. These variants are
// used only from routes that have already verified the JWT and resolved the
// user id server-side (requireUser).
async function setProfileFieldById(idUser, field, value) {
    const allowed = new Set(["F_user", "Bio", "imgProfile"]);
    if (!allowed.has(field)) throw new Error("Field not editable");
    if (idUser == null) throw new Error("User not found");
    await update(ref(db, `user_data/Profile/${idUser}`), { [field]: value });
    return true;
}
async function setProfileImgProfileById(idUser, value) {
    return setProfileFieldById(idUser, "imgProfile", value);
}
async function findbyID(idN) {
    try {
        const userRef = ref(db, `user_data/Profile/${idN}`); // المسار بناءً على Id_user
        const snapshot = await get(userRef);

        if (snapshot.exists()) {
            const userData = snapshot.val();
            return userData;
        } else {
            console.log('User not found');
        }
    } catch (error) {
        throw error;
    }
}


async function find_ContentUser_byID(type,idUser) {
    try {
        const userRef = ref(db, `user_data/Profile/${idUser}/${type}`); // المسار بناءً على Id_user
        const snapshot = await get(userRef);

        if (snapshot.exists()) {
            const userData = snapshot.val();
            return userData;
        } else {
            console.log('User not found');
        }
    } catch (error) {
        throw error;
    }
}

/**
 * Look up a profile by email.
 *
 * NOTE: RTDB's `orderByChild('email').equalTo()` requires an `.indexOn` rule on
 * that child. If the rule is missing Firebase rejects the query with
 * "Index not defined" (and, before the Admin channel existed, it surfaced as
 * PERMISSION_DENIED). We therefore try the indexed query first and fall back to
 * one full-profile scan, so a missing index can never break signup/login.
 * Emails are normalized (trim + lowercase) so existing mixed-case rows match.
 */
async function findbyEmail(email) {
    const target = String(email || "").trim().toLowerCase();
    try {
        const userQuery = query(ref(db, "user_data/Profile"), orderByChild('email'), equalTo(target));
        const snapshot = await get(userQuery);
        if (snapshot.exists()) return Object.values(snapshot.val())[0];
    } catch (error) {
        // Query rejected (missing index / rules). Fall through to the scan.
        console.warn("findbyEmail: indexed query failed, scanning profiles:", error.code || error.message);
    }
    return scanProfileByEmail(target);
}

/**
 * Full-profile scan fallback — correct, just slower.
 *
 * IMPORTANT: a QUERY rejection (missing `.indexOn` / rules) is recoverable by
 * scanning, but an access failure during the scan itself is NOT: returning
 * `false` there would tell /signup "this email is free" during a database
 * outage and create a duplicate account. Those errors must propagate so the
 * route maps them to 503 SERVICE_UNAVAILABLE.
 */
async function scanProfileByEmail(target) {
    const all = await get(ref(db, "user_data/Profile")); // may throw → caller maps 503
    if (!all || !all.exists()) return false;
    const rows = all.val() || {};
    for (const row of Object.values(rows)) {
        if (!row || typeof row !== "object") continue;
        if (String(row.email || "").trim().toLowerCase() === target) return row;
    }
    return false;
}

async function findUserByEmailAndUid(email, uid) {
    try {
        // Query على email أولاً
        const userQuery = query(ref(db, "user_data/Profile"), orderByChild("email"), equalTo(email));
        const snapshot = await get(userQuery);

        if (!snapshot.exists()) return false;

        // من النتائج، نلاقي اللي uid بتاعه متطابق
        const allUsers = Object.values(snapshot.val());
        const matchedUser = allUsers.find(user => user.uid === uid);

        if (matchedUser) {
            return matchedUser; // ترجع بيانات المستخدم
        } else {
            return false; // موجود email بس uid مختلف
        }
    } catch (error) {
        console.error("findUserByEmailAndUid error:", error);
        throw error;
    }
}

async function IncreasingFollowing(idUser, idFollowedUser) {
    try {
        const userSnap = await get(ref(db, `user_data/Profile/${idUser}`));

        if (!userSnap.exists()) throw new Error("User not found");

        const userData = userSnap.val();

        let following = userData.following || [];

        // 🔥 منع التكرار
        if (!following.includes(idFollowedUser)) {
            following.push(idFollowedUser);
        }

        await update(ref(db, `user_data/Profile/${idUser}`), { following });

        return userData;

    } catch (error) {
        console.error("Error updating following:", error);
        throw error;
    }
}
async function IncreasingFollowers(idUser, idFollowedUser) {
    try {
        const snap = await get(ref(db, `user_data/Profile/${idFollowedUser}`));

        if (!snap.exists()) throw new Error("User not found");

        const userData = snap.val();

        let followers = userData.followers || [];

        // 🔥 منع التكرار
        if (!followers.includes(idUser)) {
            followers.push(idUser);
        }

        await update(ref(db, `user_data/Profile/${idFollowedUser}`), {
            followers
        });

        return true;

    } catch (error) {
        console.error("Error updating followers:", error);
        throw error;
    }
}

async function DecreaseFollowing(idUser, idFollowedUser) {
    try {
        const snap = await get(ref(db, `user_data/Profile/${idUser}`));

        if (!snap.exists()) throw new Error("User not found");

        const userData = snap.val();

        let following = userData.following || [];

        following = following.filter(id => id !== idFollowedUser);

        await update(ref(db, `user_data/Profile/${idUser}`), { following });

        return userData;

    } catch (error) {
        console.error(error);
        throw error;
    }
}

async function DecreaseFollower(idUser, idFollowedUser) {
    try {
        const snap = await get(ref(db, `user_data/Profile/${idFollowedUser}`));

        if (!snap.exists()) throw new Error("User not found");

        const userData = snap.val();

        let followers = userData.followers || [];

        followers = followers.filter(id => id !== idUser);

        await update(ref(db, `user_data/Profile/${idFollowedUser}`), {
            followers
        });

        return true;

    } catch (error) {
        console.error(error);
        throw error;
    }
}




async function addContentId_User(type,idUser, content_id) {
    try {
        // Previously fire-and-forget (.then without await): the write could
        // silently fail (e.g. findbyID returning undefined for a missing
        // profile row) and MYCONTENT would never see the content id.
        const updatedUser = await findbyID(idUser);
        if (!updatedUser) {
            console.warn(`addContentId_User: profile row missing for ${idUser}`);
            return "user-not-found";
        }

        if(type == "posts"){

            let posts = updatedUser.posts || [];
            posts.push(content_id); // للإضافة
            await update(ref(db, `user_data/Profile/${idUser}`), { posts });
        } else if(type =="articles"){
            let articles = updatedUser.articles || [];
            articles.push(content_id); // للإضافة    
            await update(ref(db, `user_data/Profile/${idUser}`), { articles });
        }
        else if(type =="novels"){
            let novels = updatedUser.novels || [];
            novels.push(content_id); // للإضافة

            await update(ref(db, `user_data/Profile/${idUser}`), { novels });
        }

        return "suc";
    } catch (error) {
        console.error("addContentId_User failed:", error?.message || error);
        throw error;
    }
}

async function deletePostsFrom_User(idUser, content_id) {
    try {
        // 1️⃣ جلب بيانات المستخدم الأساسي
        const snapshot = await get(ref(db, `user_data/Profile/${idUser}`));

        if (snapshot.exists()) {
            const userData = snapshot.val();

            // Defensive: profile may lack `posts` (old accounts / articles / novels).
            // Also handle Firebase storing an empty list as a missing field.
            const currentPosts = Array.isArray(userData.posts) ? userData.posts : [];
            const posts = currentPosts.filter((id) => String(id) !== String(content_id));

            if (posts.length === currentPosts.length) {
                console.log(`deletePostsFrom_User: id ${content_id} not in profile list — nothing to update`);
                return userData;
            }

            // 4️⃣ تحديث البيانات في Firebase
            await update(ref(db, `user_data/Profile/${idUser}`), { posts });

            // 5️⃣ جلب القيم الجديدة بعد التحديث
            const updatedSnapshot = await get(ref(db, `user_data/Profile/${idUser}`));
            const updatedData = updatedSnapshot.val();

            return updatedData;
        } else {
            throw new Error("User not found");
        }
    } catch (error) {
        console.error("Error decreasing following:", error);
        throw error;
    }
}

async function getUserSettings(userId) {
    try {
        const user = await findbyID(userId);

        if (!user) return null;

        return user.settings || defaultSettings;
    } catch (err) {
        throw err;
    }
}

async function updateUserSettings(userId, settingsData) {
    try {
        // دمج الإعدادات الجديدة فوق الموجودة — لا استبدال كامل يفقد حقولًا
        // غير مُرسلة (مثل profile الذي يُدار من صفحة البروفايل)
        const existing = await getUserSettings(userId);
        const merged = {
            ...(existing || defaultSettings),
            ...settingsData,
            // دمج القسم الفرعي مستوى عميق واحد — الأقسام المرسلة تستبدل محتواها فقط
            updatedAt: new Date().toISOString(),
        };

        await update(
            ref(db, `user_data/Profile/${userId}`),
            {
                settings: merged,
            }
        );

        return await getUserSettings(userId);
    } catch (err) {
        throw err;
    }
}

async function resetUserSettings(userId) {
    try {
        await update(
            ref(db, `user_data/Profile/${userId}`),
            {
                settings: defaultSettings,
            }
        );

        return defaultSettings;
    } catch (err) {
        throw err;
    }
}

module.exports = {
    setProfileFieldById,
    setProfileImgProfileById,
    login_user,
    logup_user_Insert,
    logup_user_check_fsp,
    logup_user_Insert_Name,
    logup_user_Insert_BIO,
    logup_user_Insert_ImgProfile,
    updateUserToInsertInteresting,
    IncreasingFollowing,
    IncreasingFollowers,
    DecreaseFollowing,
    DecreaseFollower,
    findbyID,
    find_ContentUser_byID,
    findbyEmail,
    findUserByEmailAndUid,
    addContentId_User,
    deletePostsFrom_User,
    getUserSettings,
updateUserSettings,
resetUserSettings,
};